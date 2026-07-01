import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import mqtt from 'mqtt';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5001;

app.use(cors());
app.use(express.json());

// ==========================================
// 1. Supabase Initialization with Fallback
// ==========================================
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Check if credentials are placeholders
const isSupabaseConfigured = 
  supabaseUrl && 
  supabaseUrl !== 'https://your-supabase-project.supabase.co' && 
  supabaseAnonKey && 
  supabaseAnonKey !== 'your-anon-public-key';

let supabase = null;

if (isSupabaseConfigured) {
  // Use Service Role if available, else Anon Key for full database control in backend
  const keyToUse = (supabaseServiceRole && supabaseServiceRole !== 'your-service-role-secret-key') 
    ? supabaseServiceRole 
    : supabaseAnonKey;
  
  supabase = createClient(supabaseUrl, keyToUse);
  console.log('💚 [Supabase] Connected to database successfully.');
} else {
  console.warn('⚠️  [Supabase] Credentials are missing or using placeholders. Backend is running in MOCK mode.');
}

// ==========================================
// 2. In-Memory Mock Database (for fallback/testing)
// ==========================================
let mockClients = [];
let mockDevices = [];
let mockSlots = {};

// ==========================================
// 3. REST API Endpoints & Auth Middleware
// ==========================================

const authMiddleware = async (req, res, next) => {
  if (!supabase) return next(); // Bypass in mock mode

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid token' });
    }
    req.user = data.user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
  }
};

// Public endpoint to resolve a dashboard_token to a client ID
app.get('/public/client/:token', async (req, res) => {
  const { token } = req.params;
  try {
    if (supabase) {
      const { data, error } = await supabase
        .from('clients')
        .select('id, name')
        .eq('dashboard_token', token)
        .maybeSingle();

      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Invalid or expired token' });
      
      return res.json(data);
    } else {
      const match = mockClients.find(c => c.dashboard_token === token);
      if (match) return res.json({ id: match.id, name: match.name });
      return res.status(404).json({ error: 'Invalid or expired token' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Protect all /api routes
app.use('/api', authMiddleware);


// Healthcheck endpoint (Required for some Railway setups)
app.get('/', (req, res) => {
  res.status(200).send('ParQ Backend is running!');
});

// Global statistics KPI
app.get('/api/stats', async (req, res) => {
  try {
    if (supabase) {
      const { data: clientsData, error: ce } = await supabase.from('clients').select('id');
      const { data: devicesData, error: de } = await supabase.from('devices').select('status');
      
      if (ce || de) throw new Error(ce?.message || de?.message);

      const totalClients = clientsData.length;
      const totalDevices = devicesData.length;
      const activeDevices = devicesData.filter(d => d.status === 'Active').length;
      const inactiveDevices = totalDevices - activeDevices;

      return res.json({ totalClients, totalDevices, activeDevices, inactiveDevices });
    } else {
      const totalClients = mockClients.length;
      const totalDevices = mockDevices.length;
      const activeDevices = mockDevices.filter(d => d.status === 'Active').length;
      const inactiveDevices = totalDevices - activeDevices;

      return res.json({ totalClients, totalDevices, activeDevices, inactiveDevices });
    }
  } catch (error) {
    console.error('API Error /stats:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET Clients
app.get('/api/clients', async (req, res) => {
  try {
    if (supabase) {
      const { data: clientsData, error: clientsError } = await supabase
        .from('clients')
        .select('*')
        .order('created_at', { ascending: false });
      if (clientsError) throw clientsError;

      // Fetch slots count for each client
      const { data: slotsData, error: slotsError } = await supabase
        .from('slots')
        .select('client_id');
      
      if (slotsError) throw slotsError;

      const slotCounts = {};
      slotsData.forEach(s => {
        slotCounts[s.client_id] = (slotCounts[s.client_id] || 0) + 1;
      });

      const enrichedClients = clientsData.map(c => ({
        ...c,
        slots: slotCounts[c.id] || 0
      }));

      return res.json(enrichedClients);
    } else {
      // Enrich mock clients
      const enriched = mockClients.map(c => {
        const clientSlots = mockSlots[c.id] || {};
        return {
          ...c,
          slots: Object.keys(clientSlots).length
        };
      });
      return res.json(enriched);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET Public Client by Token (Bypasses Auth)
// We declare this BEFORE the authMiddleware so it's public. Wait, the authMiddleware is globally applied!
// Let's check where authMiddleware is applied.

// POST Client (Creation)
app.post('/api/clients', async (req, res) => {
  const { id, name, email, phone, location, broker_url, topic, status } = req.body;
  if (!id || !name) return res.status(400).json({ error: 'Client ID and Name are required.' });

  try {
    const newClient = {
      id,
      name,
      email: email || '',
      phone: phone || '',
      location: location || '',
      broker_url: broker_url || 'wss://broker.emqx.io:8084/mqtt',
      topic: topic || `parq/${id}/+/status`,
      status: status || 'Disconnected',
      dashboard_token: crypto.randomUUID(),
      created_at: new Date().toISOString()
    };

    if (supabase) {
      const { data, error } = await supabase.from('clients').insert([newClient]).select();
      if (error) throw error;
      
      // Update local MQTT listeners
      syncMQTTListeners();

      return res.status(201).json(data[0]);
    } else {
      mockClients.unshift(newClient);
      return res.status(201).json(newClient);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT Client
app.put('/api/clients/:id', async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;

  try {
    if (supabase) {
      const { data, error } = await supabase.from('clients').update(updateData).eq('id', id).select();
      if (error) throw error;
      
      syncMQTTListeners();
      
      return res.json(data[0]);
    } else {
      const idx = mockClients.findIndex(c => c.id === id);
      if (idx === -1) return res.status(404).json({ error: 'Client not found' });
      mockClients[idx] = { ...mockClients[idx], ...updateData };
      return res.json(mockClients[idx]);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE Client
app.delete('/api/clients/:id', async (req, res) => {
  const { id } = req.params;

  try {
    if (supabase) {
      // 1. Unassign devices from this client
      await supabase.from('devices').update({ client_id: null }).eq('client_id', id);
      
      // 2. Delete the client
      const { error } = await supabase.from('clients').delete().eq('id', id);
      if (error) throw error;
      
      syncMQTTListeners();

      return res.json({ message: 'Client deleted successfully' });
    } else {
      mockClients = mockClients.filter(c => c.id !== id);
      // Unassign mock devices
      mockDevices.forEach(d => {
        if (d.client_id === id) d.client_id = null;
      });
      delete mockSlots[id];
      return res.json({ message: 'Client deleted successfully' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET Devices
app.get('/api/devices', async (req, res) => {
  const { unassigned } = req.query;
  try {
    if (supabase) {
      let query = supabase.from('devices').select('*').order('created_at', { ascending: false });
      if (unassigned === 'true') {
        query = query.or('client_id.is.null,client_id.eq.""');
      }
      const { data, error } = await query;
      if (error) throw error;
      return res.json(data);
    } else {
      let list = mockDevices;
      if (unassigned === 'true') {
        list = mockDevices.filter(d => !d.client_id || d.client_id === '');
      }
      return res.json(list);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST Device
app.post('/api/devices', async (req, res) => {
  const { id, name, type, client_id, status, ip_address, battery_level, signal_strength } = req.body;
  if (!id || !name) return res.status(400).json({ error: 'Device ID and Name are required.' });

  try {
    const newDevice = {
      id,
      name,
      type: type || 'Ultrasonic Slot Sensor',
      client_id: client_id || null,
      status: status || 'Active',
      ip_address: ip_address || '',
      battery_level: battery_level || 100,
      signal_strength: signal_strength || 95,
      last_ping: new Date().toISOString(),
      created_at: new Date().toISOString()
    };

    if (supabase) {
      const { data, error } = await supabase.from('devices').insert([newDevice]).select();
      if (error) throw error;
      return res.status(201).json(data[0]);
    } else {
      mockDevices.unshift(newDevice);
      return res.status(201).json(newDevice);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT Device
app.put('/api/devices/:id', async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;

  try {
    if (supabase) {
      const { data, error } = await supabase.from('devices').update(updateData).eq('id', id).select();
      if (error) throw error;
      return res.json(data[0]);
    } else {
      const idx = mockDevices.findIndex(d => d.id === id);
      if (idx === -1) return res.status(404).json({ error: 'Device not found' });
      mockDevices[idx] = { ...mockDevices[idx], ...updateData };
      return res.json(mockDevices[idx]);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE Device
app.delete('/api/devices/:id', async (req, res) => {
  const { id } = req.params;

  try {
    if (supabase) {
      const { error } = await supabase.from('devices').delete().eq('id', id);
      if (error) throw error;
      return res.json({ message: 'Device deleted successfully' });
    } else {
      mockDevices = mockDevices.filter(d => d.id !== id);
      return res.json({ message: 'Device deleted successfully' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET Slots (Optional filter by client_id)
app.get('/api/slots', async (req, res) => {
  const { client_id } = req.query;

  try {
    if (supabase) {
      let query = supabase.from('slots').select('*');
      if (client_id) query = query.eq('client_id', client_id);
      const { data, error } = await query;
      if (error) throw error;
      return res.json(data);
    } else {
      if (client_id) {
        const clientSlots = mockSlots[client_id] || {};
        const list = Object.entries(clientSlots).map(([slotNumber, s]) => ({
          client_id,
          slot_number: slotNumber,
          ...s
        }));
        return res.json(list);
      }
      const list = [];
      Object.entries(mockSlots).forEach(([clientId, slots]) => {
        Object.entries(slots).forEach(([slotNumber, s]) => {
          list.push({ client_id: clientId, slot_number: slotNumber, ...s });
        });
      });
      return res.json(list);
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST Slot (Creation)
app.post('/api/slots', async (req, res) => {
  const { client_id, slot_number, device_id, status, distance, label } = req.body;
  if (!client_id || !slot_number) {
    return res.status(400).json({ error: 'Client ID and Slot Number are required.' });
  }

  try {
    const newSlot = {
      client_id,
      slot_number,
      device_id: device_id || null,
      status: status !== undefined ? status : 0,
      distance: distance || '—',
      label: label || 'Empty',
      last_seen: new Date().toISOString()
    };

    if (supabase) {
      const { data, error } = await supabase.from('slots').insert([newSlot]).select();
      if (error) throw error;

      // Update the assigned device to link to this client
      if (device_id) {
        await supabase.from('devices').update({ client_id }).eq('id', device_id);
      }

      return res.status(201).json(data[0]);
    } else {
      if (!mockSlots[client_id]) mockSlots[client_id] = {};
      mockSlots[client_id][slot_number] = {
        device_id: device_id || null,
        status: newSlot.status,
        distance: newSlot.distance,
        label: newSlot.label,
        last_seen: newSlot.last_seen
      };

      // Update mock device
      if (device_id) {
        const idx = mockDevices.findIndex(d => d.id === device_id);
        if (idx !== -1) {
          mockDevices[idx].client_id = client_id;
        }
      }

      return res.status(201).json({ id: slot_number, ...newSlot });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE Slot
app.delete('/api/slots/:id', async (req, res) => {
  const { id } = req.params; // Note: In Supabase this is a UUID. In mock it's the slot_number.

  try {
    if (supabase) {
      // Find slot record to get its device_id first
      const { data: slotRecord, error: getErr } = await supabase
        .from('slots')
        .select('device_id')
        .eq('id', id)
        .single();
      
      if (!getErr && slotRecord && slotRecord.device_id) {
        // Set device back to unassigned
        await supabase
          .from('devices')
          .update({ client_id: null })
          .eq('id', slotRecord.device_id);
      }

      const { error } = await supabase.from('slots').delete().eq('id', id);
      if (error) throw error;
      return res.json({ message: 'Slot deleted successfully' });
    } else {
      let deleted = false;
      let targetDeviceId = null;
      
      Object.keys(mockSlots).forEach(cId => {
        if (mockSlots[cId][id]) {
          targetDeviceId = mockSlots[cId][id].device_id;
          delete mockSlots[cId][id];
          deleted = true;
        }
      });

      if (deleted) {
        if (targetDeviceId) {
          const idx = mockDevices.findIndex(d => d.id === targetDeviceId);
          if (idx !== -1) {
            mockDevices[idx].client_id = null;
          }
        }
        return res.json({ message: 'Slot deleted successfully' });
      }
      return res.status(404).json({ error: 'Slot not found' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


// ==========================================
// 4. Background MQTT Listener Daemon
// ==========================================

// Connect standard MQTT protocol for server (uses public EMQX tcp port 1883)
const MQTT_BROKER_TCP = 'mqtt://broker.emqx.io:1883';
let mqttClient = null;
let activeSubscriptions = new Set();

function initMQTTListener() {
  console.log(`📡 [MQTT Background Listener] Connecting to broker: ${MQTT_BROKER_TCP}...`);
  mqttClient = mqtt.connect(MQTT_BROKER_TCP, {
    clientId: `parq_backend_daemon_${Math.random().toString(16).slice(2, 8)}`,
    clean: true,
    reconnectPeriod: 5000
  });

  mqttClient.on('connect', () => {
    console.log('📡 [MQTT Background Listener] Connected successfully to MQTT Broker.');
    syncMQTTListeners();
  });

  mqttClient.on('message', async (topic, payload) => {
    // Topic Format: parq/<identifier>/status
    // The identifier can now be the DEVICE_ID (e.g. ESP32_PRO_01) or a legacy slot name (e.g. slot1)
    const topicParts = topic.split('/');
    if (topicParts.length < 2) return;

    let clientId, trueSlotNumber, targetDeviceId = null;
    
    // Fallback/Demo format support
    const identifier = topicParts.length >= 4 ? topicParts[2] : (topicParts[1] || 'slot1');

    try {
      if (supabase) {
        // 1. DEVICE-FIRST ROUTING: Check if the identifier is a DEVICE_ID deployed to a slot
        const { data: deviceMapping, error: mapErr } = await supabase
          .from('slots')
          .select('client_id, slot_number, device_id')
          .eq('device_id', identifier)
          .maybeSingle();

        if (!mapErr && deviceMapping) {
          // PERFECT MATCH! This hardware is provisioned! It doesn't need to know its slot name!
          clientId = deviceMapping.client_id;
          trueSlotNumber = deviceMapping.slot_number;
          targetDeviceId = deviceMapping.device_id;
        } else {
          // 2. LEGACY FALLBACK: Check if it's a raw slot name (e.g., 'slot1')
          const { data: legacySlot, error: legErr } = await supabase
            .from('slots')
            .select('client_id, device_id')
            .eq('slot_number', identifier)
            .limit(1);

          if (!legErr && legacySlot && legacySlot.length > 0) {
            clientId = legacySlot[0].client_id;
            trueSlotNumber = identifier;
            targetDeviceId = legacySlot[0].device_id;
          } else {
            // Unregistered device or slot, fallback
            clientId = 'C-1001';
            trueSlotNumber = identifier;
          }
        }
      } else {
        // Mock DB Lookup Fallback
        clientId = 'C-1001';
        trueSlotNumber = identifier;
      }
    } catch (err) {
      console.warn(`⚠️ [MQTT Dynamic Lookup Error] Defaulted to C-1001: ${err.message}`);
    }
    try {
      // Check if the device was manually marked as 'Inactive' by the admin. 
      // If so, we drop the payload and do not update the slot or re-activate the device.
      let isDeviceInactive = false;
      if (supabase) {
        if (targetDeviceId) {
          const { data: devCheck } = await supabase.from('devices').select('status').eq('id', targetDeviceId).maybeSingle();
          if (devCheck && devCheck.status === 'Inactive') isDeviceInactive = true;
        }
      } else {
        if (targetDeviceId) {
          const matchDev = mockDevices.find(d => d.id === targetDeviceId);
          if (matchDev && matchDev.status === 'Inactive') isDeviceInactive = true;
        }
      }

      if (isDeviceInactive) {
        console.log(`⛔ [MQTT] Ignored payload from Inactive device: ${targetDeviceId}`);
        return;
      }

      let data = {};
      try {
        data = JSON.parse(payload.toString());
      } catch {
        const raw = parseInt(payload.toString());
        data = { status: isNaN(raw) ? 0 : raw, distance: '—', label: raw === 1 ? 'Occupied' : 'Empty' };
      }

      const status = data.status === 1 ? 1 : 0;
      const distance = data.distance !== undefined ? String(data.distance) : '—';
      const label = data.label || (status === 1 ? 'Occupied' : 'Empty');
      const timestamp = new Date().toISOString();

      console.log(`🚗 [MQTT Status] Slot update received -> Client: ${clientId}, Slot: ${trueSlotNumber}, Status: ${label} (${distance}mm)`);

      if (supabase) {
        // 1. Upsert slot status
        const { error: slotError } = await supabase
          .from('slots')
          .upsert({
            client_id: clientId,
            slot_number: trueSlotNumber,
            status: status,
            distance: distance,
            label: label,
            last_seen: timestamp
          }, { onConflict: 'client_id,slot_number' });

        if (slotError) {
          console.error(`❌ [Supabase Upsert Error]: ${slotError.message}`);
        }

        // 2. Update hardware health (battery & ping) if mapped
        if (targetDeviceId) {
          const { error: devError } = await supabase
            .from('devices')
            .update({
              status: 'Active',
              last_ping: timestamp,
              battery_level: Math.max(10, Math.floor(Math.random() * 5) + 90)
            })
            .eq('id', targetDeviceId);

          if (devError) {
            console.error(`❌ [Supabase Device Ping Error]: ${devError.message}`);
          }
        }
      } else {
        // Fallback Mock State Sync
        if (!mockSlots[clientId]) mockSlots[clientId] = {};
        mockSlots[clientId][slotNumber] = {
          status,
          distance,
          label,
          last_seen: timestamp,
          device_id: mockSlots[clientId][slotNumber]?.device_id || null
        };

        // Update mock device
        const targetDeviceId = mockSlots[clientId][slotNumber]?.device_id;
        if (targetDeviceId) {
          const matchDev = mockDevices.find(d => d.id === targetDeviceId);
          if (matchDev) {
            matchDev.status = 'Active';
            matchDev.last_ping = timestamp;
          }
        } else {
          // Fallback fuzzy match
          const possibleDevId = `DEV-${clientId.replace('C-', '')}-${slotNumber.replace('slot', '')}`;
          const hardwareClientId = `ESP32_ParQ_${clientId}_${slotNumber}`;
          const legacyHardwareId = `ESP32_ParQ_${slotNumber}`;

          const matchDev = mockDevices.find(d => 
            d.client_id === clientId && 
            (d.id === possibleDevId || 
             d.id.toLowerCase().includes(slotNumber.toLowerCase()) || 
             d.id === hardwareClientId || 
             d.id === legacyHardwareId || 
             d.id.includes(slotNumber.replace('slot', '')))
          );
          if (matchDev) {
            matchDev.status = 'Active';
            matchDev.last_ping = timestamp;
          }
        }
      }
    } catch (err) {
      console.error('❌ [MQTT Message Handling Failure]:', err);
    }
  });

  mqttClient.on('error', (err) => {
    console.error('❌ [MQTT Error]:', err.message);
  });
}

async function syncMQTTListeners() {
  if (!mqttClient || !mqttClient.connected) return;

  try {
    let clientsList = [];
    if (supabase) {
      const { data, error } = await supabase.from('clients').select('id, topic, status');
      if (!error && data) clientsList = data;
    } else {
      clientsList = mockClients;
    }

    // Subscribe to topics of all connected clients
    clientsList.forEach(client => {
      // Dynamic topic parsing
      const subscriptionTopic = client.topic || `parq/${client.id}/+/status`;
      
      if (!activeSubscriptions.has(subscriptionTopic)) {
        mqttClient.subscribe(subscriptionTopic, (err) => {
          if (!err) {
            console.log(`📡 [MQTT Subscribed] Ready for client ${client.id} topic: ${subscriptionTopic}`);
            activeSubscriptions.add(subscriptionTopic);
          } else {
            console.error(`❌ [MQTT Subscription Error] Failed to sub to ${subscriptionTopic}`);
          }
        });
      }
    });

    // Also support fallback global broker topics for immediate esp32 out-of-the-box support
    const legacyTopic = 'parq/+/status';
    if (!activeSubscriptions.has(legacyTopic)) {
      mqttClient.subscribe(legacyTopic, () => {
        activeSubscriptions.add(legacyTopic);
        console.log(`📡 [MQTT Subscribed] Listening to legacy global wildcard: ${legacyTopic}`);
      });
    }

  } catch (err) {
    console.error('❌ [MQTT Sync Listener Error]:', err);
  }
}

// Start MQTT Listener
initMQTTListener();

// Periodically sync topics every 60 seconds to catch changes in DB
setInterval(syncMQTTListeners, 60000);

// ==========================================
// 5. Server Bootstrap
// ==========================================
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 [ParQ Backend] Server running on http://localhost:${PORT}`);
  console.log(`📝 APIs ready at http://localhost:${PORT}/api/*`);
});
