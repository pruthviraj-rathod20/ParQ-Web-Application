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

app.use((req, res, next) => {
  console.log(`[REQ] ${req.method} ${req.url} | Auth: ${req.headers.authorization ? req.headers.authorization.substring(0, 25) + '...' : 'NONE'}`);
  next();
});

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
// 2. Client Keys Registry & Mock Database
// ==========================================
let mockClients = [];
let mockDevices = [];
let mockSlots = {};

// In-memory lookup cache: dashboardKey <-> { clientId, authUserId, email, dashboardKey }
const clientKeyMap = new Map(); // dashboardKey -> clientInfo
const clientToKeyMap = new Map(); // clientId -> dashboardKey

// Slot-level previous status tracking: "${clientId}:${slotNumber.toUpperCase()}" -> status (0 | 1)
const slotStateMap = new Map();
// Client-specific state-transition activity logs: clientId -> Array<ActivityEvent> (max 50)
const clientActivityLogs = new Map();

async function syncInitialSlotStates() {
  try {
    if (supabase) {
      const { data, error } = await supabase.from('slots').select('client_id, slot_number, status, label');
      if (!error && data) {
        data.forEach(s => {
          if (s.client_id && s.slot_number) {
            const key = `${s.client_id}:${String(s.slot_number).toUpperCase()}`;
            const sNum = Number(s.status);
            const isMaint = sNum === 2 || String(s.label || '').toLowerCase() === 'maintenance';
            slotStateMap.set(key, isMaint ? 2 : (sNum === 1 ? 1 : 0));
          }
        });
        console.log(`📡 [State Tracker] Initialized slot states for ${slotStateMap.size} slots.`);
      }
    }
  } catch (err) {
    console.warn('⚠️ [State Tracker] Could not sync initial slot states:', err.message);
  }
}

function generateDashboardKey() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let randomPart = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    randomPart += chars[bytes[i] % chars.length];
  }
  return `c_${randomPart}`;
}

async function syncClientKeysRegistry() {
  try {
    if (supabase) {
      // 1. Fetch all clients from DB
      const { data: clientsData, error: cErr } = await supabase
        .from('clients')
        .select('id, name, email, status');
      if (cErr) {
        console.error('Error fetching clients for key sync:', cErr);
        return;
      }

      // 2. Fetch all auth users from Supabase
      const { data: usersData, error: uErr } = await supabase.auth.admin.listUsers();
      if (uErr) {
        console.error('Error listing auth users for key sync:', uErr);
        return;
      }

      const users = usersData?.users || [];

      for (const client of (clientsData || [])) {
        // Find matching auth user for this client
        let matchedUser = users.find(u => u.user_metadata?.client_id === client.id) ||
          users.find(u => client.email && u.email?.toLowerCase() === client.email?.toLowerCase());

        let key = matchedUser?.user_metadata?.dashboard_key;

        // If client already had a key in memory, retain it
        if (!key && clientToKeyMap.has(client.id)) {
          key = clientToKeyMap.get(client.id);
        }

        // If still no key, generate one
        if (!key) {
          key = generateDashboardKey();
        }

        // Ensure user metadata has dashboard_key and client_id
        if (matchedUser && (!matchedUser.user_metadata?.dashboard_key || !matchedUser.user_metadata?.client_id)) {
          await supabase.auth.admin.updateUserById(matchedUser.id, {
            user_metadata: {
              ...(matchedUser.user_metadata || {}),
              role: 'client',
              client_id: client.id,
              client_name: client.name,
              dashboard_key: key
            }
          });
        }

        clientKeyMap.set(key, {
          clientId: client.id,
          authUserId: matchedUser?.id || null,
          email: client.email || matchedUser?.email || '',
          dashboardKey: key
        });
        clientToKeyMap.set(client.id, key);
      }
    } else {
      mockClients.forEach(c => {
        if (!c.dashboard_key) {
          c.dashboard_key = generateDashboardKey();
        }
        clientKeyMap.set(c.dashboard_key, {
          clientId: c.id,
          authUserId: 'mock-user-' + c.id,
          email: c.email || '',
          dashboardKey: c.dashboard_key
        });
        clientToKeyMap.set(c.id, c.dashboard_key);
      });
    }
  } catch (err) {
    console.error('syncClientKeysRegistry error:', err);
  }
}

// Initial sync
syncClientKeysRegistry();
syncInitialSlotStates();
setInterval(syncClientKeysRegistry, 60000);
setInterval(syncInitialSlotStates, 60000);

// ==========================================
// 3. REST API Endpoints & Auth Middleware
// ==========================================

const authMiddleware = async (req, res, next) => {
  // Allow unauthenticated resolution of client basic info for login cards
  if (req.path.startsWith('/api/client/resolve/')) {
    return next();
  }

  if (!supabase) {
    req.user = { id: 'mock-admin', role: 'admin' };
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  if (supabaseServiceRole && token === supabaseServiceRole) {
    req.user = { id: 'service-role-admin', role: 'admin' };
    return next();
  }
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid token' });
    }
    req.user = data.user;

    const meta = data.user.user_metadata || {};
    const appMeta = data.user.app_metadata || {};

    // Admin role resolution: role === 'admin' OR no client_id attached OR admin email
    if (meta.role === 'admin' || appMeta.role === 'admin' || (!meta.client_id && !appMeta.client_id) || data.user.email === 'adminparq@gmail.com') {
      req.user.role = 'admin';
    } else {
      req.user.role = 'client';
      req.user.clientId = meta.client_id || appMeta.client_id;
      req.user.dashboardKey = meta.dashboard_key || appMeta.dashboard_key;
    }

    next();
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorized: Token verification failed' });
  }
};

const requireAdmin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    return next();
  }
  return res.status(403).json({ error: 'Forbidden: Admin access required.' });
};

// Public endpoint to resolve a dashboard token/ID to client metadata and its live slots
app.get('/public/client/:token', async (req, res) => {
  const { token } = req.params;
  try {
    let client = null;
    let resolvedId = token;

    // Check if token is actually a dashboardKey
    if (clientKeyMap.has(token)) {
      resolvedId = clientKeyMap.get(token).clientId;
    }

    if (supabase) {
      const { data, error } = await supabase
        .from('clients')
        .select('id, name, broker_url, topic, status')
        .eq('id', resolvedId)
        .maybeSingle();

      if (error) throw error;
      client = data;
    } else {
      const match = mockClients.find(c => c.dashboard_token === token || c.dashboard_key === token || c.id === token);
      if (match) client = match;
    }

    if (!client) {
      return res.status(404).json({ error: 'Invalid or expired token' });
    }

    let slotsList = [];
    if (supabase) {
      const { data: slotsData, error: sErr } = await supabase
        .from('slots')
        .select('*')
        .eq('client_id', client.id);
      if (!sErr && slotsData) {
        slotsList = slotsData;
      }
    } else {
      const cSlots = mockSlots[client.id] || {};
      slotsList = Object.entries(cSlots).map(([slotNumber, s]) => ({
        client_id: client.id,
        slot_number: slotNumber,
        ...s
      }));
    }

    const key = clientToKeyMap.get(client.id) || client.id;

    return res.json({
      id: client.id,
      name: client.name,
      broker_url: client.broker_url || 'wss://broker.emqx.io:8084/mqtt',
      topic: client.topic || `parq/${client.id}/+/status`,
      status: client.status || 'Connected',
      dashboard_key: key,
      slots: slotsList
    });
  } catch (error) {
    console.error('Public client fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Public endpoint to get live slots for a client (for polling / refreshes)
app.get('/public/client/:token/slots', async (req, res) => {
  const { token } = req.params;
  try {
    let targetClientId = token;
    if (clientKeyMap.has(token)) {
      targetClientId = clientKeyMap.get(token).clientId;
    }

    let slotsList = [];
    if (supabase) {
      const { data: slotsData, error: sErr } = await supabase
        .from('slots')
        .select('*')
        .eq('client_id', targetClientId);
      if (sErr) throw sErr;
      slotsList = slotsData || [];
    } else {
      const cSlots = mockSlots[targetClientId] || {};
      slotsList = Object.entries(cSlots).map(([slotNumber, s]) => ({
        client_id: targetClientId,
        slot_number: slotNumber,
        ...s
      }));
    }
    return res.json(slotsList);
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

// ==========================================
// Client Portal Public Resolution (For Login Screen)
// ==========================================
app.get('/api/client/resolve/:dashboardKey', async (req, res) => {
  const { dashboardKey } = req.params;
  try {
    let resolvedClientId = null;
    const clientInfo = clientKeyMap.get(dashboardKey);

    if (clientInfo) {
      resolvedClientId = clientInfo.clientId;
    } else {
      if (supabase) {
        const { data: usersData } = await supabase.auth.admin.listUsers();
        const user = (usersData?.users || []).find(u => u.user_metadata?.dashboard_key === dashboardKey);
        if (user && user.user_metadata?.client_id) {
          resolvedClientId = user.user_metadata.client_id;
        } else {
          const { data: directClient } = await supabase.from('clients').select('id').eq('id', dashboardKey).maybeSingle();
          if (directClient) resolvedClientId = directClient.id;
        }
      } else {
        const match = mockClients.find(c => c.dashboard_key === dashboardKey || c.id === dashboardKey);
        if (match) resolvedClientId = match.id;
      }
    }

    if (!resolvedClientId) {
      return res.status(404).json({ error: 'Client dashboard not found for this URL.' });
    }

    let client = null;
    if (supabase) {
      const { data, error } = await supabase
        .from('clients')
        .select('id, name, status')
        .eq('id', resolvedClientId)
        .maybeSingle();
      if (error || !data) return res.status(404).json({ error: 'Client not found.' });
      client = data;
    } else {
      client = mockClients.find(c => c.id === resolvedClientId);
      if (!client) return res.status(404).json({ error: 'Client not found.' });
    }

    return res.json({
      name: client.name,
      status: client.status,
      dashboard_key: dashboardKey
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Protect all remaining /api routes with JWT Auth
app.use('/api', authMiddleware);

// Healthcheck endpoint
app.get('/', (req, res) => {
  res.status(200).send('ParQ Backend is running!');
});

// Global statistics KPI (Admin only)
app.get('/api/stats', requireAdmin, async (req, res) => {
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
    console.error('[Admin Dashboard] Error fetching /api/stats:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// Authenticated Client Dashboard Endpoints (Multi-Tenant Isolated)
// ==========================================

app.get('/api/client/dashboard/:dashboardKey', async (req, res) => {
  const { dashboardKey } = req.params;

  try {
    let resolvedClientId = null;
    const clientInfo = clientKeyMap.get(dashboardKey);
    if (clientInfo) {
      resolvedClientId = clientInfo.clientId;
    } else {
      if (supabase) {
        const { data: usersData } = await supabase.auth.admin.listUsers();
        const user = (usersData?.users || []).find(u => u.user_metadata?.dashboard_key === dashboardKey);
        if (user && user.user_metadata?.client_id) {
          resolvedClientId = user.user_metadata.client_id;
        } else {
          const { data: directClient } = await supabase.from('clients').select('id').eq('id', dashboardKey).maybeSingle();
          if (directClient) resolvedClientId = directClient.id;
        }
      } else {
        const match = mockClients.find(c => c.dashboard_key === dashboardKey || c.id === dashboardKey);
        if (match) resolvedClientId = match.id;
      }
    }

    if (!resolvedClientId) {
      return res.status(404).json({ error: 'Client dashboard not found.' });
    }

    let client = null;
    if (supabase) {
      const { data, error } = await supabase
        .from('clients')
        .select('id, name, email, broker_url, topic, status')
        .eq('id', resolvedClientId)
        .maybeSingle();

      if (error || !data) return res.status(404).json({ error: 'Client record not found.' });
      client = data;
    } else {
      client = mockClients.find(c => c.id === resolvedClientId);
      if (!client) return res.status(404).json({ error: 'Client record not found.' });
    }

    // 1. Check if client account is disabled
    if (client.status === 'Disabled' || client.status === 'Inactive') {
      return res.status(403).json({
        error: 'Account Disabled: Please contact your ParQ administrator.',
        disabled: true
      });
    }

    // 2. Multi-tenant Authorization Enforcement:
    // Admin has full access; Client role only has access if authenticated clientId matches requested clientId
    if (req.user.role !== 'admin' && req.user.clientId !== client.id) {
      console.warn(`⛔ [Auth Violation] User (${req.user.email}, client: ${req.user.clientId}) attempted unauthorized access to Client ${client.id} (${client.name})`);
      return res.status(403).json({
        error: `Access Denied: You do not have permission to view ${client.name}'s dashboard.`,
        unauthorized: true
      });
    }

    // 3. Fetch slots for this client
    let slotsList = [];
    if (supabase) {
      const { data: slotsData, error: sErr } = await supabase
        .from('slots')
        .select('*')
        .eq('client_id', client.id);
      if (!sErr && slotsData) slotsList = slotsData;
    } else {
      const cSlots = mockSlots[client.id] || {};
      slotsList = Object.entries(cSlots).map(([slotNumber, s]) => ({
        client_id: client.id,
        slot_number: slotNumber,
        ...s
      }));
    }

    // Sort slots in ascending natural order (A1, A2, A3, A4, A5, A10, etc.)
    slotsList.sort((a, b) => {
      const aName = String(a.slot_number || a.name || '');
      const bName = String(b.slot_number || b.name || '');
      return aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
    });

    const assignedKey = clientToKeyMap.get(client.id) || dashboardKey;

    return res.json({
      id: client.id,
      name: client.name,
      email: client.email,
      broker_url: client.broker_url || 'wss://broker.emqx.io:8084/mqtt',
      topic: client.topic || `parq/${client.id}/+/status`,
      status: client.status || 'Connected',
      dashboard_key: assignedKey,
      slots: slotsList
    });
  } catch (error) {
    console.error('Client dashboard fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Live slot polling for authenticated client dashboard
app.get('/api/client/dashboard/:dashboardKey/slots', async (req, res) => {
  const { dashboardKey } = req.params;

  try {
    let resolvedClientId = null;
    const clientInfo = clientKeyMap.get(dashboardKey);
    if (clientInfo) {
      resolvedClientId = clientInfo.clientId;
    } else {
      if (supabase) {
        const { data: usersData } = await supabase.auth.admin.listUsers();
        const user = (usersData?.users || []).find(u => u.user_metadata?.dashboard_key === dashboardKey);
        if (user && user.user_metadata?.client_id) {
          resolvedClientId = user.user_metadata.client_id;
        } else {
          const { data: directClient } = await supabase.from('clients').select('id').eq('id', dashboardKey).maybeSingle();
          if (directClient) resolvedClientId = directClient.id;
        }
      } else {
        const match = mockClients.find(c => c.dashboard_key === dashboardKey || c.id === dashboardKey);
        if (match) resolvedClientId = match.id;
      }
    }

    if (!resolvedClientId) {
      return res.status(404).json({ error: 'Client dashboard not found.' });
    }

    // Tenant check
    if (req.user.role !== 'admin' && req.user.clientId !== resolvedClientId) {
      return res.status(403).json({ error: 'Access Denied', unauthorized: true });
    }

    let slotsList = [];
    if (supabase) {
      const { data: slotsData, error: sErr } = await supabase
        .from('slots')
        .select('*')
        .eq('client_id', resolvedClientId);
      if (sErr) throw sErr;
      slotsList = slotsData || [];
    } else {
      const cSlots = mockSlots[resolvedClientId] || {};
      slotsList = Object.entries(cSlots).map(([slotNumber, s]) => ({
        client_id: resolvedClientId,
        slot_number: slotNumber,
        ...s
      }));
    }
    slotsList.sort((a, b) => {
      const aName = String(a.slot_number || a.name || '');
      const bName = String(b.slot_number || b.name || '');
      return aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
    });
    return res.json(slotsList);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// Admin Client Management Endpoints
// ==========================================

// GET Clients (Admin only)
app.get('/api/clients', requireAdmin, async (req, res) => {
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

      const enrichedClients = clientsData.map(c => {
        const key = clientToKeyMap.get(c.id) || c.id;
        return {
          ...c,
          dashboard_key: key,
          dashboard_token: key,
          dashboard_url: `/client/${key}`,
          slots: slotCounts[c.id] || 0
        };
      });

      return res.json(enrichedClients);
    } else {
      const enriched = mockClients.map(c => {
        const clientSlots = mockSlots[c.id] || {};
        const key = clientToKeyMap.get(c.id) || c.id;
        return {
          ...c,
          dashboard_key: key,
          dashboard_token: key,
          dashboard_url: `/client/${key}`,
          slots: Object.keys(clientSlots).length
        };
      });
      return res.json(enriched);
    }
  } catch (error) {
    console.error('[Admin Dashboard] Error fetching /api/clients:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST Client (Creation with Pre-created Auth Account & Unique URL)
app.post('/api/clients', requireAdmin, async (req, res) => {
  const { name, email, password, phone, location, broker_url, status } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Client name is required.' });
  }
  if (!email || !email.trim()) {
    return res.status(400).json({ error: 'Client email is required.' });
  }
  const cleanEmail = email.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password is required and must be at least 6 characters.' });
  }

  try {
    let newClientId = req.body.id;
    const dashboardKey = generateDashboardKey();

    if (supabase) {
      // 1. Check duplicate email in clients table
      const { data: existingClient } = await supabase
        .from('clients')
        .select('id, name')
        .ilike('email', cleanEmail)
        .maybeSingle();

      if (existingClient) {
        return res.status(409).json({ error: `A client with email "${cleanEmail}" already exists (${existingClient.name}).` });
      }

      // 2. Check duplicate email in Supabase Auth
      const { data: usersData } = await supabase.auth.admin.listUsers();
      const existingAuth = (usersData?.users || []).find(u => u.email?.toLowerCase() === cleanEmail);
      if (existingAuth) {
        return res.status(409).json({ error: `An authentication user account with email "${cleanEmail}" already exists.` });
      }

      // 3. Generate new Client ID if needed
      if (!newClientId) {
        const { data: allClients } = await supabase.from('clients').select('id');
        const count = allClients ? allClients.length : 0;
        newClientId = `C-${1000 + count + 1}`;
        if (allClients && allClients.some(c => c.id === newClientId)) {
          newClientId = `C-${Math.floor(1000 + Math.random() * 9000)}`;
        }
      }

      // 4. Create authentication user in Supabase Auth
      const { data: authUser, error: authError } = await supabase.auth.admin.createUser({
        email: cleanEmail,
        password: password,
        email_confirm: true,
        user_metadata: {
          role: 'client',
          client_id: newClientId,
          client_name: name.trim(),
          dashboard_key: dashboardKey
        },
        app_metadata: {
          role: 'client',
          client_id: newClientId,
          dashboard_key: dashboardKey
        }
      });

      if (authError) {
        return res.status(400).json({ error: `Failed to create authentication user: ${authError.message}` });
      }

      // 5. Insert client into DB
      const newClientRecord = {
        id: newClientId,
        name: name.trim(),
        email: cleanEmail,
        phone: phone || '',
        location: location || '',
        broker_url: broker_url || 'wss://broker.emqx.io:8084/mqtt',
        topic: `parq/${newClientId}/+/status`,
        status: status || 'Connected',
        created_at: new Date().toISOString()
      };

      const { data: createdClient, error: clientInsertErr } = await supabase
        .from('clients')
        .insert([newClientRecord])
        .select();

      if (clientInsertErr) {
        // Rollback auth user
        await supabase.auth.admin.deleteUser(authUser.user.id);
        throw clientInsertErr;
      }

      // 6. Register in memory mapping
      clientKeyMap.set(dashboardKey, {
        clientId: newClientId,
        authUserId: authUser.user.id,
        email: cleanEmail,
        dashboardKey
      });
      clientToKeyMap.set(newClientId, dashboardKey);

      syncMQTTListeners();

      return res.status(201).json({
        ...createdClient[0],
        dashboard_key: dashboardKey,
        dashboard_token: dashboardKey,
        dashboard_url: `/client/${dashboardKey}`,
        initial_password: password, // Returned once for Admin success panel
        slots: 0
      });
    } else {
      newClientId = newClientId || `C-${1000 + mockClients.length + 1}`;
      const mockWithToken = {
        id: newClientId,
        name: name.trim(),
        email: cleanEmail,
        phone: phone || '',
        location: location || '',
        broker_url: broker_url || 'wss://broker.emqx.io:8084/mqtt',
        topic: `parq/${newClientId}/+/status`,
        status: status || 'Connected',
        dashboard_key: dashboardKey,
        dashboard_token: dashboardKey,
        dashboard_url: `/client/${dashboardKey}`,
        initial_password: password,
        slots: 0,
        created_at: new Date().toISOString()
      };
      mockClients.unshift(mockWithToken);
      clientKeyMap.set(dashboardKey, {
        clientId: newClientId,
        authUserId: 'mock-user-' + newClientId,
        email: cleanEmail,
        dashboardKey
      });
      clientToKeyMap.set(newClientId, dashboardKey);

      return res.status(201).json(mockWithToken);
    }
  } catch (error) {
    console.error('Error creating client:', error);
    res.status(500).json({ error: error.message });
  }
});

// Reset / Regenerate Client Password (Admin only)
const handleResetClientPassword = async (req, res) => {
  const { id } = req.params;
  try {
    let clientEmail = null;
    let authUserId = null;

    if (supabase) {
      const { data: client, error: cErr } = await supabase
        .from('clients')
        .select('id, name, email')
        .eq('id', id)
        .maybeSingle();

      if (cErr || !client) {
        return res.status(404).json({ error: 'Client not found.' });
      }

      clientEmail = client.email;

      // Find auth user
      const { data: usersData } = await supabase.auth.admin.listUsers();
      const matchedUser = (usersData?.users || []).find(u =>
        u.user_metadata?.client_id === id || (clientEmail && u.email?.toLowerCase() === clientEmail.toLowerCase())
      );

      // Generate secure new password
      const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%';
      let newPassword = 'Pq@';
      const bytes = crypto.randomBytes(8);
      for (let i = 0; i < 8; i++) {
        newPassword += chars[bytes[i] % chars.length];
      }

      if (matchedUser) {
        authUserId = matchedUser.id;
        const { error: updateErr } = await supabase.auth.admin.updateUserById(authUserId, {
          password: newPassword
        });
        if (updateErr) throw updateErr;
      } else {
        const dashKey = clientToKeyMap.get(id) || generateDashboardKey();
        const { data: createdUser, error: createErr } = await supabase.auth.admin.createUser({
          email: clientEmail || `${id.toLowerCase()}@parq.local`,
          password: newPassword,
          email_confirm: true,
          user_metadata: {
            role: 'client',
            client_id: id,
            client_name: client.name,
            dashboard_key: dashKey
          }
        });
        if (createErr) throw createErr;
        clientEmail = createdUser.user.email;
      }

      return res.json({
        success: true,
        message: 'Password reset successfully.',
        client_name: client.name,
        email: clientEmail,
        new_password: newPassword
      });
    } else {
      const client = mockClients.find(c => c.id === id);
      if (!client) return res.status(404).json({ error: 'Client not found.' });
      const newPassword = 'Pq@' + crypto.randomBytes(4).toString('hex');
      client.initial_password = newPassword;
      return res.json({
        success: true,
        message: 'Password reset successfully.',
        client_name: client.name,
        email: client.email || 'client@parq.local',
        new_password: newPassword
      });
    }
  } catch (err) {
    console.error('Password reset error:', err);
    res.status(500).json({ error: err.message });
  }
};

app.post('/api/clients/:id/reset-password', requireAdmin, handleResetClientPassword);
app.post('/api/clients/:id/regenerate-password', requireAdmin, handleResetClientPassword);

// PUT Client (Admin only)
app.put('/api/clients/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;

  try {
    if (supabase) {
      const { dashboard_token, dashboard_key, dashboard_url, initial_password, ...safeUpdateData } = updateData;
      const { data, error } = await supabase.from('clients').update(safeUpdateData).eq('id', id).select();
      if (error) throw error;

      syncMQTTListeners();

      const key = clientToKeyMap.get(id) || id;
      const updated = {
        ...data[0],
        dashboard_key: key,
        dashboard_token: key,
        dashboard_url: `/client/${key}`
      };
      return res.json(updated);
    } else {
      const idx = mockClients.findIndex(c => c.id === id);
      if (idx === -1) return res.status(404).json({ error: 'Client not found' });
      mockClients[idx] = { ...mockClients[idx], ...updateData };
      const key = clientToKeyMap.get(id) || id;
      return res.json({ ...mockClients[idx], dashboard_key: key, dashboard_url: `/client/${key}` });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE Client (Admin only)
app.delete('/api/clients/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;

  try {
    if (supabase) {
      // 1. Unassign devices from this client
      await supabase.from('devices').update({ client_id: null }).eq('client_id', id);

      // 2. Delete auth user if exists
      const { data: usersData } = await supabase.auth.admin.listUsers();
      const matchedUser = (usersData?.users || []).find(u => u.user_metadata?.client_id === id);
      if (matchedUser) {
        await supabase.auth.admin.deleteUser(matchedUser.id);
      }

      // 3. Delete the client from DB
      const { error } = await supabase.from('clients').delete().eq('id', id);
      if (error) throw error;

      // Clear key map
      const key = clientToKeyMap.get(id);
      if (key) clientKeyMap.delete(key);
      clientToKeyMap.delete(id);

      syncMQTTListeners();

      return res.json({ message: 'Client deleted successfully' });
    } else {
      mockClients = mockClients.filter(c => c.id !== id);
      mockDevices.forEach(d => {
        if (d.client_id === id) d.client_id = null;
      });
      delete mockSlots[id];
      const key = clientToKeyMap.get(id);
      if (key) clientKeyMap.delete(key);
      clientToKeyMap.delete(id);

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
    console.error('[Admin Dashboard] Error fetching /api/devices:', error);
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
  const { id } = req.params;

  try {
    if (supabase) {
      // Find slot record to get its device_id first
      const { data: slotRecord, error: getErr } = await supabase
        .from('slots')
        .select('device_id')
        .eq('id', id)
        .single();

      if (!getErr && slotRecord && slotRecord.device_id) {
        // Set device back to unassigned from slot
        await supabase
          .from('slots')
          .update({ device_id: null })
          .eq('device_id', slotRecord.device_id);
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
        return res.json({ message: 'Slot deleted successfully' });
      }
      return res.status(404).json({ error: 'Slot not found' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT Slot (General update by ID or slot_number)
app.put('/api/slots/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { slot_number, device_id, status, distance, label } = req.body;

  try {
    if (supabase) {
      let slotQuery = supabase.from('slots').select('*');
      if (id.includes('-') && id.length > 30) {
        slotQuery = slotQuery.eq('id', id);
      } else {
        slotQuery = slotQuery.ilike('slot_number', id);
      }

      const { data: currentSlot, error: findErr } = await slotQuery.maybeSingle();
      if (findErr || !currentSlot) {
        return res.status(404).json({ error: 'Slot not found' });
      }

      const updates = {};
      if (slot_number !== undefined) updates.slot_number = slot_number.trim().toUpperCase();
      if (device_id !== undefined) updates.device_id = (device_id && device_id !== 'none') ? device_id.trim() : null;
      if (status !== undefined) updates.status = Number(status);
      if (distance !== undefined) updates.distance = String(distance);
      if (label !== undefined) updates.label = label;
      updates.last_seen = new Date().toISOString();

      if (updates.device_id) {
        await supabase
          .from('slots')
          .update({ device_id: null })
          .eq('device_id', updates.device_id)
          .neq('id', currentSlot.id);

        await supabase
          .from('devices')
          .update({ client_id: currentSlot.client_id })
          .eq('id', updates.device_id);
      }

      const { data, error } = await supabase
        .from('slots')
        .update(updates)
        .eq('id', currentSlot.id)
        .select();

      if (error) throw error;
      return res.json(data[0]);
    } else {
      let targetClientId = null;
      let targetKey = null;

      Object.keys(mockSlots).forEach(cId => {
        if (mockSlots[cId][id]) {
          targetClientId = cId;
          targetKey = id;
        }
      });

      if (!targetClientId) return res.status(404).json({ error: 'Slot not found' });

      const current = mockSlots[targetClientId][targetKey];
      const newKey = slot_number ? slot_number.trim().toUpperCase() : targetKey;

      if (newKey !== targetKey) {
        delete mockSlots[targetClientId][targetKey];
      }

      mockSlots[targetClientId][newKey] = {
        ...current,
        device_id: device_id !== undefined ? ((device_id && device_id !== 'none') ? device_id : null) : current.device_id,
        status: status !== undefined ? Number(status) : current.status,
        distance: distance !== undefined ? String(distance) : current.distance,
        label: label !== undefined ? label : current.label,
        last_seen: new Date().toISOString()
      };

      return res.json({ id: newKey, slot_number: newKey, ...mockSlots[targetClientId][newKey] });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// Client-Wise Telemetry Activity Logs Endpoint
// ==========================================

// GET /api/clients/:clientId/activity-logs (Only returns true status-transition events)
app.get('/api/clients/:clientId/activity-logs', async (req, res) => {
  const { clientId } = req.params;

  // Tenant authorization
  if (req.user && req.user.role !== 'admin' && req.user.clientId !== clientId) {
    return res.status(403).json({ error: 'Access Denied: Tenant isolation violation', unauthorized: true });
  }

  const logs = clientActivityLogs.get(clientId) || [];
  return res.json(logs);
});

// ==========================================
// Client-Wise Slots Management Endpoints
// ==========================================

// GET /api/clients/:clientId/slots
app.get('/api/clients/:clientId/slots', async (req, res) => {
  const { clientId } = req.params;

  // Tenant authorization
  if (req.user && req.user.role !== 'admin' && req.user.clientId !== clientId) {
    return res.status(403).json({ error: 'Access Denied: Tenant isolation violation', unauthorized: true });
  }

  try {
    if (supabase) {
      const { data, error } = await supabase
        .from('slots')
        .select('*')
        .eq('client_id', clientId)
        .order('slot_number', { ascending: true });

      if (error) throw error;
      const sorted = (data || []).sort((a, b) => {
        const aName = String(a.slot_number || a.name || '');
        const bName = String(b.slot_number || b.name || '');
        return aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
      });
      return res.json(sorted);
    } else {
      const clientSlots = mockSlots[clientId] || {};
      const list = Object.entries(clientSlots).map(([slotNumber, s]) => ({
        client_id: clientId,
        slot_number: slotNumber,
        ...s
      }));
      list.sort((a, b) => {
        const aName = String(a.slot_number || a.name || '');
        const bName = String(b.slot_number || b.name || '');
        return aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
      });
      return res.json(list);
    }
  } catch (error) {
    console.error(`Error fetching slots for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/clients/:clientId/slots
app.post('/api/clients/:clientId/slots', requireAdmin, async (req, res) => {
  const { clientId } = req.params;
  const { slot_number, device_id, status, distance, label } = req.body;

  if (!slot_number || !slot_number.trim()) {
    return res.status(400).json({ error: 'Slot ID / Number is required.' });
  }

  const cleanSlotNumber = slot_number.trim().toUpperCase();

  try {
    if (supabase) {
      // Check if slot already exists for this client
      const { data: existing } = await supabase
        .from('slots')
        .select('id, slot_number')
        .eq('client_id', clientId)
        .ilike('slot_number', cleanSlotNumber)
        .maybeSingle();

      if (existing) {
        return res.status(409).json({ error: `Slot "${cleanSlotNumber}" already exists for this client.` });
      }

      const assignedDev = (device_id && device_id.trim() !== '' && device_id !== 'none') ? device_id.trim() : null;

      // If device is assigned, detach it from any other slot
      if (assignedDev) {
        await supabase
          .from('slots')
          .update({ device_id: null })
          .eq('device_id', assignedDev);

        await supabase
          .from('devices')
          .update({ client_id: clientId })
          .eq('id', assignedDev);
      }

      const statusNum = status !== undefined ? Number(status) : 0;
      const isMaint = statusNum === 2 || String(label || '').toLowerCase() === 'maintenance';
      const isOcc = !isMaint && statusNum === 1;
      const finalStatus = isMaint ? 2 : (isOcc ? 1 : 0);
      const finalLabel = label || (isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty'));
      const finalDist = isMaint ? '—' : (distance || '—');

      const newSlot = {
        client_id: clientId,
        slot_number: cleanSlotNumber,
        device_id: assignedDev,
        status: finalStatus,
        distance: finalDist,
        label: finalLabel,
        last_seen: new Date().toISOString()
      };

      const { data, error } = await supabase
        .from('slots')
        .insert([newSlot])
        .select();

      if (error) throw error;
      slotStateMap.set(`${clientId}:${cleanSlotNumber}`, finalStatus);
      return res.status(201).json(data[0]);
    } else {
      if (!mockSlots[clientId]) mockSlots[clientId] = {};
      if (mockSlots[clientId][cleanSlotNumber]) {
        return res.status(409).json({ error: `Slot "${cleanSlotNumber}" already exists for this client.` });
      }

      const assignedDev = (device_id && device_id.trim() !== '' && device_id !== 'none') ? device_id.trim() : null;
      if (assignedDev) {
        Object.keys(mockSlots).forEach(c => {
          Object.keys(mockSlots[c]).forEach(sn => {
            if (mockSlots[c][sn].device_id === assignedDev) {
              mockSlots[c][sn].device_id = null;
            }
          });
        });
        const dIdx = mockDevices.findIndex(d => d.id === assignedDev);
        if (dIdx !== -1) mockDevices[dIdx].client_id = clientId;
      }

      const statusNum = status !== undefined ? Number(status) : 0;
      const isMaint = statusNum === 2 || String(label || '').toLowerCase() === 'maintenance';
      const isOcc = !isMaint && statusNum === 1;
      const finalStatus = isMaint ? 2 : (isOcc ? 1 : 0);
      const finalLabel = label || (isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty'));
      const finalDist = isMaint ? '—' : (distance || '—');

      mockSlots[clientId][cleanSlotNumber] = {
        device_id: assignedDev,
        status: finalStatus,
        distance: finalDist,
        label: finalLabel,
        last_seen: new Date().toISOString()
      };

      return res.status(201).json({
        id: cleanSlotNumber,
        client_id: clientId,
        slot_number: cleanSlotNumber,
        ...mockSlots[clientId][cleanSlotNumber]
      });
    }
  } catch (error) {
    console.error(`Error adding slot for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/clients/:clientId/slots/:slotId
app.put('/api/clients/:clientId/slots/:slotId', requireAdmin, async (req, res) => {
  const { clientId, slotId } = req.params;
  const { slot_number, device_id, status, distance, label } = req.body;

  try {
    if (supabase) {
      let findQuery = supabase.from('slots').select('*').eq('client_id', clientId);
      if (slotId.includes('-') && slotId.length > 30) {
        findQuery = findQuery.eq('id', slotId);
      } else {
        findQuery = findQuery.ilike('slot_number', slotId);
      }

      const { data: slotRecord, error: findErr } = await findQuery.maybeSingle();
      if (findErr || !slotRecord) {
        return res.status(404).json({ error: 'Slot not found for this client.' });
      }

      const cleanSlotNum = slot_number ? slot_number.trim().toUpperCase() : slotRecord.slot_number;

      if (cleanSlotNum !== slotRecord.slot_number) {
        const { data: collision } = await supabase
          .from('slots')
          .select('id')
          .eq('client_id', clientId)
          .ilike('slot_number', cleanSlotNum)
          .maybeSingle();

        if (collision && collision.id !== slotRecord.id) {
          return res.status(409).json({ error: `Slot "${cleanSlotNum}" already exists for this client.` });
        }
      }

      const prevRaw = Number(slotRecord.status);
      const prevIsMaint = prevRaw === 2 || String(slotRecord.label || '').toLowerCase() === 'maintenance';
      const prevResolved = prevIsMaint ? 2 : (prevRaw === 1 ? 1 : 0);

      const updates = {
        slot_number: cleanSlotNum,
        last_seen: new Date().toISOString()
      };

      if (status !== undefined) {
        const sNum = Number(status);
        const isMaint = sNum === 2 || String(label || '').toLowerCase() === 'maintenance';
        const isOcc = !isMaint && sNum === 1;
        updates.status = isMaint ? 2 : (isOcc ? 1 : 0);
        if (label === undefined) {
          updates.label = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');
        }
        if (isMaint) {
          updates.distance = '—';
        }
      }
      if (label !== undefined) updates.label = label;
      if (distance !== undefined && updates.status !== 2) updates.distance = String(distance);

      if (device_id !== undefined) {
        const targetDev = (device_id && device_id.trim() !== '' && device_id !== 'none') ? device_id.trim() : null;
        updates.device_id = targetDev;

        if (targetDev) {
          await supabase
            .from('slots')
            .update({ device_id: null })
            .eq('device_id', targetDev)
            .neq('id', slotRecord.id);

          await supabase
            .from('devices')
            .update({ client_id: clientId })
            .eq('id', targetDev);
        }
      }

      const { data, error } = await supabase
        .from('slots')
        .update(updates)
        .eq('id', slotRecord.id)
        .select();

      if (error) throw error;

      const newResolvedStatus = updates.status !== undefined ? Number(updates.status) : prevResolved;
      slotStateMap.set(`${clientId}:${cleanSlotNum}`, newResolvedStatus);

      // Record Activity Log if status transition occurred (Requirement #7: Empty <-> Occupied <-> Maintenance)
      if (prevResolved !== newResolvedStatus) {
        const getLabel = (st) => st === 2 ? 'Maintenance' : (st === 1 ? 'Occupied' : 'Empty');
        const prevLabelStr = getLabel(prevResolved);
        const nextLabelStr = updates.label || getLabel(newResolvedStatus);
        const timestamp = new Date().toISOString();

        const transitionLog = {
          id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          client_id: clientId,
          slot_number: cleanSlotNum,
          status: newResolvedStatus,
          label: nextLabelStr,
          previous_status: prevLabelStr,
          is_occupied: newResolvedStatus === 1,
          is_maintenance: newResolvedStatus === 2,
          distance: newResolvedStatus === 2 ? '—' : (updates.distance || slotRecord.distance || '—'),
          timestamp: timestamp,
          time: new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        };

        if (!clientActivityLogs.has(clientId)) {
          clientActivityLogs.set(clientId, []);
        }
        const clientLogs = clientActivityLogs.get(clientId);
        clientLogs.unshift(transitionLog);
        if (clientLogs.length > 50) clientLogs.pop();

        console.log(`🎯 [ADMIN STATUS CHANGE] Slot ${cleanSlotNum} (${clientId}): ${prevLabelStr} -> ${nextLabelStr}`);

        // Realtime Broadcast Event to Admin & Client Dashboards
        try {
          const telemetryEvent = {
            client_id: clientId,
            slot_number: cleanSlotNum,
            device_id: updates.device_id !== undefined ? updates.device_id : slotRecord.device_id,
            status: newResolvedStatus,
            label: nextLabelStr,
            distance: newResolvedStatus === 2 ? '—' : (updates.distance || slotRecord.distance || '—'),
            timestamp,
            is_transition: true,
            previous_status: prevLabelStr
          };
          const bChannel1 = supabase.channel(`telemetry:${clientId}`);
          bChannel1.send({ type: 'broadcast', event: 'telemetry', payload: telemetryEvent }).catch(() => {});
          const bChannel2 = supabase.channel(`telemetry_broadcast:${clientId}`);
          bChannel2.send({ type: 'broadcast', event: 'telemetry', payload: telemetryEvent }).catch(() => {});
        } catch (bErr) {
          console.warn('[Broadcast exception]:', bErr.message);
        }
      }

      return res.json(data[0]);
    } else {
      const clientSlots = mockSlots[clientId] || {};
      const currentKey = Object.keys(clientSlots).find(k => k.toLowerCase() === slotId.toLowerCase());
      if (!currentKey) return res.status(404).json({ error: 'Slot not found' });

      const current = clientSlots[currentKey];
      const newKey = slot_number ? slot_number.trim().toUpperCase() : currentKey;

      if (newKey !== currentKey) {
        delete clientSlots[currentKey];
      }

      const targetDev = device_id !== undefined
        ? ((device_id && device_id !== 'none') ? device_id.trim() : null)
        : current.device_id;

      if (targetDev) {
        Object.keys(mockSlots).forEach(c => {
          Object.keys(mockSlots[c]).forEach(sn => {
            if (mockSlots[c][sn].device_id === targetDev && (c !== clientId || sn !== newKey)) {
              mockSlots[c][sn].device_id = null;
            }
          });
        });
        const dIdx = mockDevices.findIndex(d => d.id === targetDev);
        if (dIdx !== -1) mockDevices[dIdx].client_id = clientId;
      }

      const prevRaw = Number(current.status);
      const prevIsMaint = prevRaw === 2 || String(current.label || '').toLowerCase() === 'maintenance';
      const prevResolved = prevIsMaint ? 2 : (prevRaw === 1 ? 1 : 0);

      let newStatus = prevResolved;
      let newLabel = current.label || (prevResolved === 1 ? 'Occupied' : 'Empty');

      if (status !== undefined) {
        const sNum = Number(status);
        const isMaint = sNum === 2 || String(label || '').toLowerCase() === 'maintenance';
        const isOcc = !isMaint && sNum === 1;
        newStatus = isMaint ? 2 : (isOcc ? 1 : 0);
        newLabel = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');
      }
      if (label !== undefined) newLabel = label;

      clientSlots[newKey] = {
        ...current,
        device_id: targetDev,
        status: newStatus,
        label: newLabel,
        distance: newStatus === 2 ? '—' : (distance !== undefined ? String(distance) : current.distance),
        last_seen: new Date().toISOString()
      };

      slotStateMap.set(`${clientId}:${newKey}`, newStatus);

      if (prevResolved !== newStatus) {
        const getLabel = (st) => st === 2 ? 'Maintenance' : (st === 1 ? 'Occupied' : 'Empty');
        const prevLabelStr = getLabel(prevResolved);
        const timestamp = new Date().toISOString();
        const transitionLog = {
          id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          client_id: clientId,
          slot_number: newKey,
          status: newStatus,
          label: newLabel,
          previous_status: prevLabelStr,
          is_occupied: newStatus === 1,
          is_maintenance: newStatus === 2,
          distance: newStatus === 2 ? '—' : (clientSlots[newKey].distance || '—'),
          timestamp: timestamp,
          time: new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        };
        if (!clientActivityLogs.has(clientId)) {
          clientActivityLogs.set(clientId, []);
        }
        clientActivityLogs.get(clientId).unshift(transitionLog);
      }

      return res.json({ id: newKey, client_id: clientId, slot_number: newKey, ...clientSlots[newKey] });
    }
  } catch (error) {
    console.error(`Error updating slot for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/clients/:clientId/slots/:slotId
app.delete('/api/clients/:clientId/slots/:slotId', requireAdmin, async (req, res) => {
  const { clientId, slotId } = req.params;

  try {
    if (supabase) {
      let findQuery = supabase.from('slots').select('*').eq('client_id', clientId);
      if (slotId.includes('-') && slotId.length > 30) {
        findQuery = findQuery.eq('id', slotId);
      } else {
        findQuery = findQuery.ilike('slot_number', slotId);
      }

      const { data: slotRecord, error: findErr } = await findQuery.maybeSingle();
      if (findErr || !slotRecord) {
        return res.status(404).json({ error: 'Slot not found for this client.' });
      }

      const { error: delErr } = await supabase
        .from('slots')
        .delete()
        .eq('id', slotRecord.id);

      if (delErr) throw delErr;
      return res.json({ message: 'Slot deleted successfully', id: slotRecord.id });
    } else {
      const clientSlots = mockSlots[clientId] || {};
      const currentKey = Object.keys(clientSlots).find(k => k.toLowerCase() === slotId.toLowerCase());
      if (!currentKey) return res.status(404).json({ error: 'Slot not found' });

      delete clientSlots[currentKey];
      return res.json({ message: 'Slot deleted successfully', id: currentKey });
    }
  } catch (error) {
    console.error(`Error deleting slot for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/clients/:clientId/activity-logs
app.get('/api/clients/:clientId/activity-logs', async (req, res) => {
  const { clientId } = req.params;
  if (req.user && req.user.role !== 'admin' && req.user.clientId !== clientId) {
    return res.status(403).json({ error: 'Access Denied: Tenant isolation violation', unauthorized: true });
  }

  const logs = clientActivityLogs.get(clientId) || [];
  return res.json(logs);
});

// ==========================================
// Client-Wise Devices Management Endpoints
// ==========================================

// GET /api/clients/:clientId/devices
app.get('/api/clients/:clientId/devices', async (req, res) => {
  const { clientId } = req.params;

  // Tenant authorization
  if (req.user && req.user.role !== 'admin' && req.user.clientId !== clientId) {
    return res.status(403).json({ error: 'Access Denied: Tenant isolation violation', unauthorized: true });
  }

  try {
    if (supabase) {
      const { data: devicesData, error: devErr } = await supabase
        .from('devices')
        .select('*')
        .eq('client_id', clientId)
        .order('created_at', { ascending: false });

      if (devErr) throw devErr;

      const { data: slotsData } = await supabase
        .from('slots')
        .select('slot_number, device_id')
        .eq('client_id', clientId);

      const slotMap = new Map();
      (slotsData || []).forEach(s => {
        if (s.device_id) {
          slotMap.set(s.device_id.toLowerCase(), s.slot_number);
        }
      });

      const enriched = (devicesData || []).map(d => ({
        ...d,
        assigned_slot: slotMap.get(d.id.toLowerCase()) || null
      }));

      return res.json(enriched);
    } else {
      const clientDevices = mockDevices.filter(d => d.client_id === clientId);
      const clientSlots = mockSlots[clientId] || {};
      const slotMap = new Map();
      Object.entries(clientSlots).forEach(([sn, s]) => {
        if (s.device_id) slotMap.set(s.device_id.toLowerCase(), sn);
      });

      const enriched = clientDevices.map(d => ({
        ...d,
        assigned_slot: slotMap.get(d.id.toLowerCase()) || null
      }));

      return res.json(enriched);
    }
  } catch (error) {
    console.error(`Error fetching devices for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/clients/:clientId/devices (Register / Assign Device to Client)
app.post('/api/clients/:clientId/devices', requireAdmin, async (req, res) => {
  const { clientId } = req.params;
  const { id, name, type, status, slot_number, ip_address, battery_level, signal_strength } = req.body;

  if (!id || !id.trim()) {
    return res.status(400).json({ error: 'Device ID is required.' });
  }
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Device Name is required.' });
  }

  const cleanDeviceId = id.trim();
  const cleanName = name.trim();

  try {
    if (supabase) {
      const { data: existingDev } = await supabase
        .from('devices')
        .select('*')
        .eq('id', cleanDeviceId)
        .maybeSingle();

      let deviceRecord = null;

      if (existingDev) {
        const { data: updated, error: uErr } = await supabase
          .from('devices')
          .update({
            name: cleanName,
            type: type || existingDev.type || 'Ultrasonic Slot Sensor',
            client_id: clientId,
            status: status || existingDev.status || 'Active',
            ip_address: ip_address !== undefined ? ip_address : existingDev.ip_address,
            battery_level: battery_level !== undefined ? Number(battery_level) : existingDev.battery_level,
            signal_strength: signal_strength !== undefined ? Number(signal_strength) : existingDev.signal_strength,
            last_ping: existingDev.last_ping || new Date().toISOString()
          })
          .eq('id', cleanDeviceId)
          .select();

        if (uErr) throw uErr;
        deviceRecord = updated[0];
      } else {
        const newDevice = {
          id: cleanDeviceId,
          name: cleanName,
          type: type || 'Ultrasonic Slot Sensor',
          client_id: clientId,
          status: status || 'Active',
          ip_address: ip_address || '',
          battery_level: battery_level !== undefined ? Number(battery_level) : 100,
          signal_strength: signal_strength !== undefined ? Number(signal_strength) : 95,
          last_ping: new Date().toISOString(),
          created_at: new Date().toISOString()
        };

        const { data: inserted, error: iErr } = await supabase
          .from('devices')
          .insert([newDevice])
          .select();

        if (iErr) throw iErr;
        deviceRecord = inserted[0];
      }

      if (slot_number && slot_number !== 'none') {
        const cleanSlotNumber = slot_number.trim().toUpperCase();

        await supabase
          .from('slots')
          .update({ device_id: null })
          .eq('device_id', cleanDeviceId);

        await supabase
          .from('slots')
          .update({ device_id: cleanDeviceId })
          .eq('client_id', clientId)
          .ilike('slot_number', cleanSlotNumber);

        deviceRecord.assigned_slot = cleanSlotNumber;
      }

      return res.status(201).json(deviceRecord);
    } else {
      let matchIdx = mockDevices.findIndex(d => d.id === cleanDeviceId);
      let dev = null;

      if (matchIdx !== -1) {
        mockDevices[matchIdx] = {
          ...mockDevices[matchIdx],
          name: cleanName,
          type: type || mockDevices[matchIdx].type,
          client_id: clientId,
          status: status || mockDevices[matchIdx].status
        };
        dev = mockDevices[matchIdx];
      } else {
        dev = {
          id: cleanDeviceId,
          name: cleanName,
          type: type || 'Ultrasonic Slot Sensor',
          client_id: clientId,
          status: status || 'Active',
          ip_address: ip_address || '',
          battery_level: battery_level || 100,
          signal_strength: signal_strength || 95,
          last_ping: new Date().toISOString(),
          created_at: new Date().toISOString()
        };
        mockDevices.unshift(dev);
      }

      if (slot_number && slot_number !== 'none') {
        const cleanSlotNumber = slot_number.trim().toUpperCase();
        if (mockSlots[clientId] && mockSlots[clientId][cleanSlotNumber]) {
          mockSlots[clientId][cleanSlotNumber].device_id = cleanDeviceId;
        }
        dev.assigned_slot = cleanSlotNumber;
      }

      return res.status(201).json(dev);
    }
  } catch (error) {
    console.error(`Error registering device for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/clients/:clientId/devices/:deviceId
app.put('/api/clients/:clientId/devices/:deviceId', requireAdmin, async (req, res) => {
  const { clientId, deviceId } = req.params;
  const { name, type, status, slot_number, ip_address, battery_level, signal_strength } = req.body;

  try {
    if (supabase) {
      const updates = {};
      if (name !== undefined) updates.name = name.trim();
      if (type !== undefined) updates.type = type;
      if (status !== undefined) updates.status = status;
      if (ip_address !== undefined) updates.ip_address = ip_address;
      if (battery_level !== undefined) updates.battery_level = Number(battery_level);
      if (signal_strength !== undefined) updates.signal_strength = Number(signal_strength);

      const { data: updatedDev, error: devErr } = await supabase
        .from('devices')
        .update(updates)
        .eq('id', deviceId)
        .select();

      if (devErr) throw devErr;
      if (!updatedDev || updatedDev.length === 0) {
        return res.status(404).json({ error: 'Device not found.' });
      }

      let assigned_slot = null;
      if (slot_number !== undefined) {
        if (!slot_number || slot_number === 'none' || slot_number === '') {
          await supabase
            .from('slots')
            .update({ device_id: null })
            .eq('device_id', deviceId);
        } else {
          const cleanSlot = slot_number.trim().toUpperCase();
          await supabase
            .from('slots')
            .update({ device_id: null })
            .eq('device_id', deviceId);

          await supabase
            .from('slots')
            .update({ device_id: deviceId })
            .eq('client_id', clientId)
            .ilike('slot_number', cleanSlot);

          assigned_slot = cleanSlot;
        }
      }

      return res.json({ ...updatedDev[0], assigned_slot });
    } else {
      const idx = mockDevices.findIndex(d => d.id === deviceId);
      if (idx === -1) return res.status(404).json({ error: 'Device not found' });

      mockDevices[idx] = {
        ...mockDevices[idx],
        ...(name !== undefined && { name: name.trim() }),
        ...(type !== undefined && { type }),
        ...(status !== undefined && { status }),
        ...(ip_address !== undefined && { ip_address }),
        ...(battery_level !== undefined && { battery_level: Number(battery_level) }),
        ...(signal_strength !== undefined && { signal_strength: Number(signal_strength) })
      };

      if (slot_number !== undefined) {
        if (!slot_number || slot_number === 'none') {
          if (mockSlots[clientId]) {
            Object.keys(mockSlots[clientId]).forEach(sn => {
              if (mockSlots[clientId][sn].device_id === deviceId) {
                mockSlots[clientId][sn].device_id = null;
              }
            });
          }
        } else {
          const cleanSlot = slot_number.trim().toUpperCase();
          if (mockSlots[clientId] && mockSlots[clientId][cleanSlot]) {
            mockSlots[clientId][cleanSlot].device_id = deviceId;
          }
        }
      }

      return res.json(mockDevices[idx]);
    }
  } catch (error) {
    console.error(`Error updating device ${deviceId} for client ${clientId}:`, error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/clients/:clientId/devices/:deviceId/assign
app.post('/api/clients/:clientId/devices/:deviceId/assign', requireAdmin, async (req, res) => {
  const { clientId, deviceId } = req.params;
  const { slot_number } = req.body;

  try {
    if (supabase) {
      await supabase
        .from('devices')
        .update({ client_id: clientId })
        .eq('id', deviceId);

      if (slot_number && slot_number !== 'none') {
        const cleanSlot = slot_number.trim().toUpperCase();

        await supabase
          .from('slots')
          .update({ device_id: null })
          .eq('device_id', deviceId);

        await supabase
          .from('slots')
          .update({ device_id: deviceId })
          .eq('client_id', clientId)
          .ilike('slot_number', cleanSlot);
      }

      return res.json({ success: true, message: 'Device assigned successfully', deviceId, clientId, slot_number });
    } else {
      const idx = mockDevices.findIndex(d => d.id === deviceId);
      if (idx !== -1) mockDevices[idx].client_id = clientId;

      if (slot_number && slot_number !== 'none') {
        const cleanSlot = slot_number.trim().toUpperCase();
        if (mockSlots[clientId] && mockSlots[clientId][cleanSlot]) {
          mockSlots[clientId][cleanSlot].device_id = deviceId;
        }
      }
      return res.json({ success: true, message: 'Device assigned successfully' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/clients/:clientId/devices/:deviceId/unassign
app.post('/api/clients/:clientId/devices/:deviceId/unassign', requireAdmin, async (req, res) => {
  const { clientId, deviceId } = req.params;
  const { scope } = req.body; // 'slot' or 'all'

  try {
    if (supabase) {
      await supabase
        .from('slots')
        .update({ device_id: null })
        .eq('device_id', deviceId);

      if (scope !== 'slot') {
        await supabase
          .from('devices')
          .update({ client_id: null })
          .eq('id', deviceId);
      }

      return res.json({ success: true, message: 'Device unassigned successfully' });
    } else {
      if (mockSlots[clientId]) {
        Object.keys(mockSlots[clientId]).forEach(sn => {
          if (mockSlots[clientId][sn].device_id === deviceId) {
            mockSlots[clientId][sn].device_id = null;
          }
        });
      }
      if (scope !== 'slot') {
        const idx = mockDevices.findIndex(d => d.id === deviceId);
        if (idx !== -1) mockDevices[idx].client_id = null;
      }
      return res.json({ success: true, message: 'Device unassigned successfully' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/clients/:clientId/devices/:deviceId
app.delete('/api/clients/:clientId/devices/:deviceId', requireAdmin, async (req, res) => {
  const { clientId, deviceId } = req.params;

  try {
    if (supabase) {
      await supabase
        .from('slots')
        .update({ device_id: null })
        .eq('device_id', deviceId);

      const { error } = await supabase
        .from('devices')
        .delete()
        .eq('id', deviceId);

      if (error) throw error;
      return res.json({ message: 'Device deleted successfully' });
    } else {
      mockDevices = mockDevices.filter(d => d.id !== deviceId);
      if (mockSlots[clientId]) {
        Object.keys(mockSlots[clientId]).forEach(sn => {
          if (mockSlots[clientId][sn].device_id === deviceId) {
            mockSlots[clientId][sn].device_id = null;
          }
        });
      }
      return res.json({ message: 'Device deleted successfully' });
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
  let isTransition = false;
  let prevLabel = 'Empty';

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

    console.log("[TELEMETRY] Device:", targetDeviceId, "Client:", clientId);
    console.log("[TELEMETRY] Slot:", trueSlotNumber);

    // Slot-level state transition detection
    const slotKey = `${clientId}:${String(trueSlotNumber).toUpperCase()}`;
    let prevStatus = slotStateMap.get(slotKey);

    if (prevStatus === undefined) {
      const { data: curSlot } = await supabase
        .from('slots')
        .select('status, label')
        .eq('client_id', clientId)
        .ilike('slot_number', trueSlotNumber)
        .maybeSingle();

      if (curSlot && curSlot.status !== undefined) {
        const curStatusNum = Number(curSlot.status);
        prevStatus = (curStatusNum === 2 || String(curSlot.label || '').toLowerCase() === 'maintenance')
          ? 2
          : (curStatusNum === 1 ? 1 : 0);
      } else {
        prevStatus = 0; // Default slot state is Empty (0)
      }
    }

    // CRITICAL (Requirement #6): If slot is in Maintenance, incoming MQTT telemetry MUST NOT overwrite it!
    if (prevStatus === 2) {
      console.log(`🔒 [TELEMETRY] Slot ${trueSlotNumber} (${clientId}) is in Maintenance. Preserving Maintenance status.`);

      // Still update Device Health in Supabase so hardware heartbeat is fresh
      if (targetDeviceId) {
        const devUpdate = {
          status: 'Active',
          last_ping: timestamp
        };
        if (data.ip || data.ip_address) devUpdate.ip_address = String(data.ip || data.ip_address);
        if (data.battery !== undefined || data.battery_level !== undefined) {
          const parsedBat = Number(data.battery !== undefined ? data.battery : data.battery_level);
          if (!isNaN(parsedBat)) devUpdate.battery_level = Math.max(0, Math.min(100, Math.round(parsedBat)));
        }
        await supabase.from('devices').update(devUpdate).eq('id', targetDeviceId);
      }
      return { success: true, maintenance: true };
    }

    isTransition = (prevStatus !== status);
    prevLabel = prevStatus === 1 ? 'Occupied' : 'Empty';

    // Update tracked state for this slot
    slotStateMap.set(slotKey, status);

    if (isTransition) {
      const transitionLog = {
        id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        client_id: clientId,
        slot_number: trueSlotNumber,
        status: status,
        label: label,
        previous_status: prevLabel,
        is_occupied: isOccupied,
        distance: distance,
        timestamp: timestamp,
        time: new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      };

      if (!clientActivityLogs.has(clientId)) {
        clientActivityLogs.set(clientId, []);
      }
      const clientLogs = clientActivityLogs.get(clientId);
      clientLogs.unshift(transitionLog);
      if (clientLogs.length > 50) clientLogs.pop();

      console.log(`🎯 [STATE TRANSITION] Slot ${trueSlotNumber} (${clientId}): ${prevLabel} -> ${label} (dist: ${distance}mm)`);
    } else {
      console.log(`ℹ️ [TELEMETRY] Slot ${trueSlotNumber} (${clientId}) status unchanged (${label}, dist: ${distance}mm). Skipped activity log.`);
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
      console.error(`[TELEMETRY] Supabase Slot Upsert Error: ${upsertErr.message}`);
    } else {
      console.log("[TELEMETRY] Supabase update successful");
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
        console.error(`[TELEMETRY] Supabase Device Ping Error: ${devUpdateErr.message}`);
      }
    }

    // Step G: Realtime Broadcast Event to Admin & Client Dashboards
    try {
      const telemetryEvent = {
        client_id: clientId,
        slot_number: trueSlotNumber,
        device_id: targetDeviceId,
        status,
        label,
        distance,
        timestamp,
        is_transition: isTransition,
        previous_status: prevLabel
      };
      const bChannel1 = supabase.channel(`telemetry:${clientId}`);
      bChannel1.send({
        type: 'broadcast',
        event: 'telemetry',
        payload: telemetryEvent
      }).catch(bErr => console.error('[TELEMETRY] Broadcast error (telemetry):', bErr.message));

      const bChannel2 = supabase.channel(`telemetry_broadcast:${clientId}`);
      bChannel2.send({
        type: 'broadcast',
        event: 'telemetry',
        payload: telemetryEvent
      }).catch(bErr => console.error('[TELEMETRY] Broadcast error (telemetry_broadcast):', bErr.message));
    } catch (bErr) {
      console.error('[TELEMETRY] Broadcast exception:', bErr.message);
    }
  } else {
    // In-Memory Mock Fallback Mode
    clientId = clientId || 'C-1001';
    trueSlotNumber = trueSlotNumber || candidateSlotId || candidateDevId || 'slot1';

    const slotKey = `${clientId}:${String(trueSlotNumber).toUpperCase()}`;
    let prevStatus = slotStateMap.get(slotKey);
    if (prevStatus === undefined) {
      const mockSlot = mockSlots[clientId]?.[trueSlotNumber];
      const sNum = mockSlot ? Number(mockSlot.status) : 0;
      prevStatus = (sNum === 2 || String(mockSlot?.label || '').toLowerCase() === 'maintenance')
        ? 2
        : (sNum === 1 ? 1 : 0);
    }

    if (prevStatus === 2) {
      console.log(`🔒 [TELEMETRY MOCK] Slot ${trueSlotNumber} (${clientId}) is in Maintenance. Preserving Maintenance status.`);
      return { success: true, maintenance: true };
    }

    isTransition = (prevStatus !== status);
    prevLabel = prevStatus === 1 ? 'Occupied' : 'Empty';
    slotStateMap.set(slotKey, status);

    if (isTransition) {
      const transitionLog = {
        id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        client_id: clientId,
        slot_number: trueSlotNumber,
        status: status,
        label: label,
        previous_status: prevLabel,
        is_occupied: isOccupied,
        distance: distance,
        timestamp: timestamp,
        time: new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      };

      if (!clientActivityLogs.has(clientId)) {
        clientActivityLogs.set(clientId, []);
      }
      const clientLogs = clientActivityLogs.get(clientId);
      clientLogs.unshift(transitionLog);
      if (clientLogs.length > 50) clientLogs.pop();

      console.log(`🎯 [STATE TRANSITION MOCK] Slot ${trueSlotNumber} (${clientId}): ${prevLabel} -> ${label} (dist: ${distance}mm)`);
    }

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
    timestamp,
    is_transition: isTransition,
    previous_status: prevLabel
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
    console.log('[MQTT] Connected');
    syncMQTTListeners();
  });

  mqttClient.on('message', async (topic, payload) => {
    console.log('[MQTT] MESSAGE:', topic, payload.toString());
    try {
      await processIncomingTelemetry({
        topic,
        rawPayload: payload,
        source: 'MQTT'
      });
    } catch (err) {
      console.error('[TELEMETRY] MQTT Message Handling Error:', err.message);
    }
  });

  mqttClient.on('error', (err) => {
    console.error('[TELEMETRY] MQTT Client Error:', err.message);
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
          console.log('[MQTT] Subscribed:', globalTopic);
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
              console.log('[MQTT] Subscribed:', subTopic);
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
