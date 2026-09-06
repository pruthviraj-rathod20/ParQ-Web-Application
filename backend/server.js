import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import mqtt from 'mqtt';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';

dotenv.config();

// Loaded env variables to run on correct port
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
        .eq('id', token)
        .maybeSingle();

      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Invalid or expired token' });
      
      return res.json(data);
    } else {
      const match = mockClients.find(c => c.dashboard_token === token || c.id === token);
      if (match) return res.json({ id: match.id, name: match.name });
      return res.status(404).json({ error: 'Invalid or expired token' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Public endpoint for hardware devices/gateways to push telemetry via HTTP
app.post('/public/telemetry', async (req, res) => {
  try {
    const result = await processIncomingTelemetry({
      rawPayload: req.body,
      source: 'HTTP'
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('❌ [HTTP Telemetry Error]:', error);
    return res.status(500).json({ error: error.message });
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
        dashboard_token: c.id, // Fallback to id as token since DB schema has no dashboard_token column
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
      created_at: new Date().toISOString()
    };

    if (supabase) {
      const { data, error } = await supabase.from('clients').insert([newClient]).select();
      if (error) throw error;
      
      // Update local MQTT listeners
      syncMQTTListeners();

      const created = {
        ...data[0],
        dashboard_token: data[0].id
      };
      return res.status(201).json(created);
    } else {
      const mockWithToken = {
        ...newClient,
        dashboard_token: crypto.randomUUID()
      };
      mockClients.unshift(mockWithToken);
      return res.status(201).json(mockWithToken);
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
      const { dashboard_token, ...safeUpdateData } = updateData;
      const { data, error } = await supabase.from('clients').update(safeUpdateData).eq('id', id).select();
      if (error) throw error;
      
      syncMQTTListeners();
      
      const updated = {
        ...data[0],
        dashboard_token: data[0].id
      };
      return res.json(updated);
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
// 4. Background Telemetry Processor & MQTT Listener Daemon
// ==========================================

/**
 * Universal telemetry processor for both MQTT and HTTP inputs.
 * Normalizes device status, resolves client & slot mapping, and synchronizes Supabase in real-time.
 */
async function processIncomingTelemetry({ topic = '', rawPayload, source = 'MQTT' }) {
  // 1. Parse raw payload
  let data = {};
  if (typeof rawPayload === 'object' && rawPayload !== null && !Buffer.isBuffer(rawPayload)) {
    data = rawPayload;
  } else {
    const strPayload = rawPayload ? rawPayload.toString().trim() : '';
    try {
      data = JSON.parse(strPayload);
    } catch {
      const rawNum = parseInt(strPayload, 10);
      if (!isNaN(rawNum)) {
        if (rawNum === 0 || rawNum === 1) {
          data = { status: rawNum, label: rawNum === 1 ? 'Occupied' : 'Empty' };
        } else {
          // Likely a raw distance in mm
          data = { distance: rawNum };
        }
      } else {
        data = { raw: strPayload };
      }
    }
  }

  // 2. Extract potential identifiers from payload and topic
  const payloadDevId = data.device_id || data.deviceId || data.id || data.sensor_id || null;
  const payloadSlotId = data.slot_number || data.slot || data.slot_id || null;
  const payloadClientId = data.client_id || data.clientId || null;

  let topicClient = null;
  let topicIdentifier = null;

  if (topic) {
    const parts = topic.split('/').filter(Boolean);
    // Topic formats supported:
    // - parq/<identifier>/status (length 3, e.g. parq/ESP32_PRO_01/status or parq/slot1/status)
    // - parq/<clientId>/<identifier>/status (length 4, e.g. parq/C-1001/a1/status)
    // - parq/<clientId>/<identifier> (length 3)
    // - parq/<identifier> (length 2)
    if (parts.length >= 4) {
      topicClient = parts[1];
      topicIdentifier = parts[2];
    } else if (parts.length === 3) {
      if (parts[2].toLowerCase() === 'status' || parts[2].toLowerCase() === 'data') {
        topicIdentifier = parts[1];
      } else {
        topicClient = parts[1];
        topicIdentifier = parts[2];
      }
    } else if (parts.length === 2) {
      topicIdentifier = parts[1];
    }
  }

  const candidateDevId = payloadDevId || topicIdentifier || null;
  const candidateSlotId = payloadSlotId || (topicClient ? topicIdentifier : null);
  const candidateClientId = payloadClientId || topicClient || null;

  // 3. Status & Distance Normalization
  // Evaluate Occupied vs Empty deterministically
  const rawStatus = data.status !== undefined ? data.status : (data.occupied !== undefined ? data.occupied : null);
  const rawLabel = String(data.label || data.state || '').trim().toLowerCase();

  let numericDistance = NaN;
  if (data.distance !== undefined && data.distance !== null && data.distance !== '—' && data.distance !== '') {
    numericDistance = Number(data.distance);
  }

  let status = 0; // Default: Empty when no valid occupied trigger is found
  let isOccupied = false;

  if (
    rawStatus === 1 ||
    rawStatus === '1' ||
    rawStatus === true ||
    rawLabel === 'occupied' ||
    (!isNaN(numericDistance) && numericDistance > 0 && numericDistance < 350)
  ) {
    isOccupied = true;
    status = 1;
  } else if (
    rawStatus === 0 ||
    rawStatus === '0' ||
    rawStatus === false ||
    rawLabel === 'empty' ||
    (!isNaN(numericDistance) && numericDistance >= 350)
  ) {
    isOccupied = false;
    status = 0;
  } else {
    // When no data / indeterminate data, status safely remains 0 (Empty)
    status = 0;
  }

  const label = isOccupied ? 'Occupied' : 'Empty';
  const distance = (!isNaN(numericDistance) && numericDistance > 0) ? String(Math.round(numericDistance)) : '—';
  const timestamp = new Date().toISOString();

  // 4. Resolve Device, Slot, and Client mapping in Database
  let clientId = candidateClientId;
  let trueSlotNumber = null;
  let targetDeviceId = candidateDevId;

  if (supabase) {
    // Step A: Search for slot explicitly mapped to this device_id (case-insensitive)
    if (candidateDevId) {
      let slotQuery = supabase
        .from('slots')
        .select('client_id, slot_number, device_id')
        .ilike('device_id', candidateDevId);

      if (clientId) {
        slotQuery = slotQuery.eq('client_id', clientId);
      }

      const { data: slotByDev, error: sErr } = await slotQuery.maybeSingle();
      if (!sErr && slotByDev) {
        clientId = slotByDev.client_id;
        trueSlotNumber = slotByDev.slot_number;
        targetDeviceId = slotByDev.device_id;
      }
    }

    // Step B: If not resolved via device_id in slots, check devices table
    if (!trueSlotNumber && candidateDevId) {
      const { data: devRecord, error: dErr } = await supabase
        .from('devices')
        .select('id, client_id, status')
        .ilike('id', candidateDevId)
        .maybeSingle();

      if (!dErr && devRecord) {
        targetDeviceId = devRecord.id;
        if (devRecord.client_id) {
          clientId = devRecord.client_id;
        }

        // Try to find any slot associated with this device or client
        if (clientId) {
          const { data: clientSlots } = await supabase
            .from('slots')
            .select('slot_number, device_id')
            .eq('client_id', clientId);

          if (clientSlots && clientSlots.length > 0) {
            const exactDevMatch = clientSlots.find(s => s.device_id && s.device_id.toLowerCase() === candidateDevId.toLowerCase());
            if (exactDevMatch) {
              trueSlotNumber = exactDevMatch.slot_number;
            } else if (candidateSlotId) {
              const nameMatch = clientSlots.find(s => s.slot_number.toLowerCase() === candidateSlotId.toLowerCase());
              trueSlotNumber = nameMatch ? nameMatch.slot_number : candidateSlotId;
            } else {
              trueSlotNumber = clientSlots[0].slot_number;
            }
          }
        }
      }
    }

    // Step C: If still not resolved, try searching by slot_number
    if (!trueSlotNumber && candidateSlotId) {
      let slotNumQuery = supabase
        .from('slots')
        .select('client_id, slot_number, device_id')
        .ilike('slot_number', candidateSlotId);

      if (clientId) {
        slotNumQuery = slotNumQuery.eq('client_id', clientId);
      }

      const { data: slotByNum, error: nErr } = await slotNumQuery.limit(1);
      if (!nErr && slotByNum && slotByNum.length > 0) {
        clientId = slotByNum[0].client_id;
        trueSlotNumber = slotByNum[0].slot_number;
        if (!targetDeviceId && slotByNum[0].device_id) {
          targetDeviceId = slotByNum[0].device_id;
        }
      }
    }

    // Final Fallbacks
    if (!clientId) clientId = 'C-1001';
    if (!trueSlotNumber) trueSlotNumber = candidateSlotId || 'a1';

    // Step D: Inactive Device Guard
    if (targetDeviceId) {
      const { data: devCheck } = await supabase
        .from('devices')
        .select('status')
        .eq('id', targetDeviceId)
        .maybeSingle();

      if (devCheck && devCheck.status === 'Inactive') {
        console.log(`⛔ [Telemetry] Ignored payload from Inactive device: ${targetDeviceId}`);
        return { ignored: true, reason: 'Device marked Inactive' };
      }
    }

    // Step E: Update/Upsert Slot in Supabase immediately
    const slotPayload = {
      client_id: clientId,
      slot_number: trueSlotNumber,
      status: status,
      distance: distance,
      label: label,
      last_seen: timestamp
    };
    if (targetDeviceId) {
      slotPayload.device_id = targetDeviceId;
    }

    const { error: upsertErr } = await supabase
      .from('slots')
      .upsert(slotPayload, { onConflict: 'client_id,slot_number' });

    if (upsertErr) {
      console.error(`❌ [Supabase Slot Upsert Error]: ${upsertErr.message}`);
    } else {
      console.log(`🚗 [Telemetry ${source}] Slot ${trueSlotNumber} (${clientId}) -> ${label} (dist: ${distance}mm, device: ${targetDeviceId || 'N/A'})`);
    }

    // Step F: Update Device Health in Supabase
    if (targetDeviceId) {
      const devUpdate = {
        status: 'Active',
        last_ping: timestamp
      };

      if (data.ip || data.ip_address) {
        devUpdate.ip_address = String(data.ip || data.ip_address);
      }
      if (data.battery !== undefined || data.battery_level !== undefined) {
        const parsedBat = Number(data.battery !== undefined ? data.battery : data.battery_level);
        if (!isNaN(parsedBat)) {
          devUpdate.battery_level = Math.max(0, Math.min(100, Math.round(parsedBat)));
        }
      }
      if (data.rssi !== undefined || data.signal !== undefined || data.signal_strength !== undefined) {
        const parsedSig = Number(data.rssi !== undefined ? data.rssi : (data.signal !== undefined ? data.signal : data.signal_strength));
        if (!isNaN(parsedSig)) {
          devUpdate.signal_strength = Math.round(parsedSig);
        }
      }

      const { error: devUpdateErr } = await supabase
        .from('devices')
        .update(devUpdate)
        .eq('id', targetDeviceId);

      if (devUpdateErr) {
        console.error(`❌ [Supabase Device Ping Error]: ${devUpdateErr.message}`);
      }
    }
  } else {
    // In-Memory Mock Fallback Mode
    clientId = clientId || 'C-1001';
    trueSlotNumber = trueSlotNumber || candidateSlotId || candidateDevId || 'slot1';

    if (!mockSlots[clientId]) mockSlots[clientId] = {};
    mockSlots[clientId][trueSlotNumber] = {
      status,
      distance,
      label,
      last_seen: timestamp,
      device_id: targetDeviceId || mockSlots[clientId][trueSlotNumber]?.device_id || null
    };

    if (targetDeviceId) {
      const matchDev = mockDevices.find(d => d.id === targetDeviceId);
      if (matchDev) {
        matchDev.status = 'Active';
        matchDev.last_ping = timestamp;
      }
    }
  }

  return {
    client_id: clientId,
    slot_number: trueSlotNumber,
    device_id: targetDeviceId,
    status,
    label,
    distance,
    timestamp
  };
}

// Connect standard MQTT protocol for server (EMQX broker)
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
    try {
      await processIncomingTelemetry({
        topic,
        rawPayload: payload,
        source: 'MQTT'
      });
    } catch (err) {
      console.error('❌ [MQTT Message Handling Error]:', err);
    }
  });

  mqttClient.on('error', (err) => {
    console.error('❌ [MQTT Error]:', err.message);
  });
}

async function syncMQTTListeners() {
  if (!mqttClient || !mqttClient.connected) return;

  try {
    // 1. Subscribe to the global wildcard to capture all parq device status traffic
    const globalTopic = 'parq/#';
    if (!activeSubscriptions.has(globalTopic)) {
      mqttClient.subscribe(globalTopic, (err) => {
        if (!err) {
          activeSubscriptions.add(globalTopic);
          console.log(`📡 [MQTT Subscribed] Listening to: ${globalTopic}`);
        }
      });
    }

    // 2. Also register client-specific configured topics
    let clientsList = [];
    if (supabase) {
      const { data, error } = await supabase.from('clients').select('id, topic, status');
      if (!error && data) clientsList = data;
    } else {
      clientsList = mockClients;
    }

    clientsList.forEach(client => {
      const subTopic = client.topic || `parq/${client.id}/+/status`;
      if (client.status === 'Connected') {
        if (!activeSubscriptions.has(subTopic)) {
          mqttClient.subscribe(subTopic, (err) => {
            if (!err) {
              activeSubscriptions.add(subTopic);
              console.log(`📡 [MQTT Subscribed] Ready for client ${client.id}: ${subTopic}`);
            }
          });
        }
      }
    });

  } catch (err) {
    console.error('❌ [MQTT Sync Listener Error]:', err);
  }
}

// Start MQTT Listener
initMQTTListener();

// Periodically sync topics every 60 seconds
setInterval(syncMQTTListeners, 60000);

// ==========================================
// 5. Server Bootstrap
// ==========================================
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 [ParQ Backend] Server running on http://localhost:${PORT}`);
  console.log(`📝 APIs ready at http://localhost:${PORT}/api/*`);
});
