import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import mqtt from 'mqtt';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { useAuth } from '../context/AuthContext';
import { 
  ArrowLeft,
  LayoutDashboard,
  CarFront,
  Cpu,
  Radio,
  Activity,
  Settings,
  Plus,
  Edit2,
  Trash2,
  ExternalLink,
  Copy,
  Check,
  AlertCircle,
  CheckCircle2,
  Key,
  Power,
  Search,
  Link,
  Unlink,
  X,
  Clock,
  Battery,
  Wifi,
  LayoutGrid,
  List,
  Wrench,
  RefreshCw
} from 'lucide-react';

export default function ClientDetail() {
  const { clientId } = useParams();
  const navigate = useNavigate();
  const { user, getToken } = useAuth();
  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

  // Active Tab state: 'overview' | 'slots' | 'devices'
  const [activeTab, setActiveTab] = useState('overview');
  // Slots View Mode: 'cards' | 'table'
  const [slotViewMode, setSlotViewMode] = useState('cards');

  // Helper to obtain a valid Bearer token header
  const getAuthHeader = async () => {
    let token = null;
    if (getToken) {
      token = await getToken();
    }
    if (!token && user?.token) {
      token = user.token;
    }
    if (!token && isSupabaseConfigured && supabase) {
      const { data: { session } } = await supabase.auth.getSession();
      token = session?.access_token;
    }
    return token ? { 'Authorization': `Bearer ${token}` } : {};
  };

  // Client Data States
  const [client, setClient] = useState(null);
  const [broker, setBroker] = useState('wss://broker.emqx.io:8084/mqtt');
  const [topic, setTopic] = useState(`parq/${clientId}/+/status`);
  const [status, setStatus] = useState('Disconnected');
  const [clientToken, setClientToken] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  // Slots & Devices Data States
  const [slots, setSlots] = useState([]);
  const [devices, setDevices] = useState([]);
  const [unassignedDevices, setUnassignedDevices] = useState([]);
  const [logs, setLogs] = useState([]);

  // Search & Filter
  const [slotSearch, setSlotSearch] = useState('');
  const [slotStatusFilter, setSlotStatusFilter] = useState('All');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [deviceStatusFilter, setDeviceStatusFilter] = useState('All');

  // Copy states
  const [copiedUrl, setCopiedUrl] = useState(false);

  // MQTT client ref (for client fallback mode)
  const mqttClientRef = useRef(null);

  // Slot-level state tracking ref (slotId.toUpperCase() -> numericStatus: 0 | 1)
  const previousSlotStatusRef = useRef(new Map());

  // Modals
  const [isEditClientModalOpen, setIsEditClientModalOpen] = useState(false);
  const [clientFormName, setClientFormName] = useState('');
  const [clientFormEmail, setClientFormEmail] = useState('');
  const [clientFormPhone, setClientFormPhone] = useState('');
  const [clientFormLocation, setClientFormLocation] = useState('');
  const [clientFormStatus, setClientFormStatus] = useState('Connected');

  // Slot Modals
  const [isAddSlotModalOpen, setIsAddSlotModalOpen] = useState(false);
  const [isEditSlotModalOpen, setIsEditSlotModalOpen] = useState(false);
  const [slotFormNumber, setSlotFormNumber] = useState('');
  const [slotFormDevice, setSlotFormDevice] = useState('');
  const [slotFormStatus, setSlotFormStatus] = useState(0);
  const [slotFormDistance, setSlotFormDistance] = useState('—');
  const [editingSlot, setEditingSlot] = useState(null);

  // Device Modals
  const [isRegisterDeviceModalOpen, setIsRegisterDeviceModalOpen] = useState(false);
  const [isAssignExistingModalOpen, setIsAssignExistingModalOpen] = useState(false);
  const [isEditDeviceModalOpen, setIsEditDeviceModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState(null);
  const [deviceFormId, setDeviceFormId] = useState('');
  const [deviceFormName, setDeviceFormName] = useState('');
  const [deviceFormType, setDeviceFormType] = useState('Ultrasonic Slot Sensor');
  const [deviceFormSlot, setDeviceFormSlot] = useState('');
  const [deviceFormStatus, setDeviceFormStatus] = useState('Active');
  const [selectedExistingDeviceId, setSelectedExistingDeviceId] = useState('');

  // Password reset modals
  const [isConfirmResetModalOpen, setIsConfirmResetModalOpen] = useState(false);
  const [isResetPasswordModalOpen, setIsResetPasswordModalOpen] = useState(false);
  const [resetSuccessData, setResetSuccessData] = useState(null);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [copiedResetCreds, setCopiedResetCreds] = useState(false);

  // Form error states
  const [modalError, setModalError] = useState('');

  // Unique client dashboard URL
  const userDashboardBase = import.meta.env.VITE_USER_DASHBOARD_URL 
    ? import.meta.env.VITE_USER_DASHBOARD_URL.replace(/\/$/, '')
    : `${window.location.protocol}//${window.location.hostname}:5174`;
  const activeKey = clientToken || client?.dashboard_key || clientId;
  const userDashboardUrl = `${userDashboardBase}/client/${activeKey}`;

  const handleCopyLink = () => {
    navigator.clipboard.writeText(userDashboardUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const nowTime = () => {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  /**
   * Records live activity log ONLY on genuine parking slot STATUS CHANGES:
   * 1. Empty -> Occupied: Add ONE log entry
   * 2. Occupied -> Empty: Add ONE log entry
   * 3. Empty -> Empty: DO NOT ADD LOG
   * 4. Occupied -> Occupied: DO NOT ADD LOG
   * 5. Repeated MQTT telemetry messages with the same status: DO NOT ADD LOG
   * 6. Distance changes while status remains the same: DO NOT ADD LOG
   * 7. Dual MQTT & Supabase Realtime broadcast deduplication
   */
  const recordActivityLog = (slotId, label, isOcc, dist, eventTimestamp, statusOverride) => {
    if (!slotId) return;
    const slotKey = String(slotId).trim().toUpperCase();

    let currentStatus = 0;
    if (statusOverride !== undefined) {
      currentStatus = Number(statusOverride);
    } else if (label?.toLowerCase() === 'maintenance') {
      currentStatus = 2;
    } else if (isOcc || label?.toLowerCase() === 'occupied') {
      currentStatus = 1;
    } else {
      currentStatus = 0;
    }

    const prevStatus = previousSlotStatusRef.current.get(slotKey);

    // If status has not changed, do NOT create a log entry
    if (prevStatus !== undefined && prevStatus === currentStatus) {
      return;
    }

    // If slot had never reported before, check if it's already in this state in the slots array
    if (prevStatus === undefined) {
      const existing = slots.find(s => String(s.slot_number).toUpperCase() === slotKey);
      if (existing && (Number(existing.status) === currentStatus || (currentStatus === 2 && existing.label?.toLowerCase() === 'maintenance'))) {
        previousSlotStatusRef.current.set(slotKey, currentStatus);
        return;
      }
    }

    // A real transition occurred: Empty <-> Occupied <-> Maintenance
    previousSlotStatusRef.current.set(slotKey, currentStatus);

    const timeString = eventTimestamp 
      ? new Date(eventTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : nowTime();

    const displayLabel = currentStatus === 2 ? 'Maintenance' : (currentStatus === 1 ? 'Occupied' : 'Empty');
    const displayDist = currentStatus === 2 ? '—' : ((dist !== undefined && dist !== null && dist !== '' && dist !== '—') ? String(dist) : '—');

    setLogs(prev => {
      // Guard against rapid duplicate arrival
      if (prev.length > 0) {
        const top = prev[0];
        if (top.slotId?.toUpperCase() === slotKey && top.status === currentStatus) {
          return prev;
        }
      }
      const newLog = {
        id: Date.now() + Math.random(),
        slotId: slotId,
        label: displayLabel,
        status: currentStatus,
        isOcc: currentStatus === 1,
        isMaint: currentStatus === 2,
        dist: displayDist,
        time: timeString
      };
      return [newLog, ...prev].slice(0, 30);
    });
  };

  const addLog = (slotId, label, isOcc, dist, eventTimestamp) => {
    recordActivityLog(slotId, label, isOcc, dist, eventTimestamp);
  };

  // 1. Fetch Client Profile & Configuration
  const fetchClientProfile = async () => {
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients`, { headers });
      if (res.ok) {
        const clientsList = await res.json();
        const found = clientsList.find(c => c.id === clientId);
        if (found) {
          setClient(found);
          setBroker(found.broker_url || 'wss://broker.emqx.io:8084/mqtt');
          setTopic(found.topic || `parq/${clientId}/+/status`);
          setStatus(found.status || 'Connected');
          if (found.dashboard_key || found.dashboard_token) {
            setClientToken(found.dashboard_key || found.dashboard_token);
          }
        }
      }
    } catch (err) {
      console.warn('Error fetching client profile:', err);
    }
  };

  // 2. Fetch Slots for this Client
  const fetchClientSlots = async () => {
    try {
      const headers = await getAuthHeader();
      // Try dedicated client-scoped endpoint first
      let res = await fetch(`${API_URL}/clients/${clientId}/slots`, { headers });
      if (!res.ok) {
        // Fallback to query param
        res = await fetch(`${API_URL}/slots?client_id=${clientId}`, { headers });
      }

      if (res.ok) {
        const data = await res.json();
        setSlots(data || []);
        // Seed initial slot state tracking map so steady-state incoming telemetry doesn't trigger false transitions
        if (data && data.length > 0) {
          data.forEach(s => {
            if (s.slot_number) {
              const key = String(s.slot_number).toUpperCase();
              if (!previousSlotStatusRef.current.has(key)) {
                previousSlotStatusRef.current.set(key, s.status === 1 ? 1 : 0);
              }
            }
          });
        }
      }
    } catch (err) {
      console.warn('Error fetching client slots:', err);
    }
  };

  // 3. Fetch Devices for this Client
  const fetchClientDevices = async () => {
    try {
      const headers = await getAuthHeader();
      let res = await fetch(`${API_URL}/clients/${clientId}/devices`, { headers });
      if (!res.ok) {
        // Fallback
        res = await fetch(`${API_URL}/devices`, { headers });
        if (res.ok) {
          const allDevs = await res.json();
          const filtered = allDevs.filter(d => d.client_id === clientId);
          setDevices(filtered);
          return;
        }
      } else {
        const data = await res.json();
        setDevices(data || []);
      }
    } catch (err) {
      console.warn('Error fetching client devices:', err);
    }
  };

  // 4. Fetch Unassigned Devices from Global Inventory
  const fetchUnassignedDevices = async () => {
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/devices?unassigned=true`, { headers });
      if (res.ok) {
        const data = await res.json();
        setUnassignedDevices(data || []);
      }
    } catch (err) {
      console.warn('Error fetching unassigned devices:', err);
    }
  };

  // 5. Fetch Historical State-Transition Activity Logs
  const fetchActivityLogs = async () => {
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients/${clientId}/activity-logs`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data) && data.length > 0) {
          setLogs(data.map(item => {
            const isMaint = item.is_maintenance || Number(item.status) === 2 || String(item.label || '').toLowerCase() === 'maintenance';
            const isOcc = !isMaint && (item.is_occupied || Number(item.status) === 1 || String(item.label || '').toLowerCase() === 'occupied');
            const displayLabel = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');
            return {
              id: item.id || Date.now() + Math.random(),
              slotId: item.slot_number,
              label: displayLabel,
              status: isMaint ? 2 : (isOcc ? 1 : 0),
              isOcc,
              isMaint,
              dist: isMaint ? '—' : ((item.distance !== undefined && item.distance !== null && item.distance !== '' && item.distance !== '—') ? String(item.distance) : '—'),
              time: item.time || new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
            };
          }));
        }
      }
    } catch (err) {
      console.warn('Error fetching activity logs:', err);
    }
  };

  // Initial Load and Realtime Subscriptions
  useEffect(() => {
    setIsLoading(true);
    Promise.all([
      fetchClientProfile(),
      fetchClientSlots(),
      fetchClientDevices(),
      fetchUnassignedDevices(),
      fetchActivityLogs()
    ]).finally(() => setIsLoading(false));

    // Supabase Realtime Channels
    if (isSupabaseConfigured && supabase) {
      // Channel 1: Slots for this client
      const slotsChannel = supabase
        .channel(`client_detail_slots:${clientId}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'slots',
          filter: `client_id=eq.${clientId}`
        }, payload => {
          if (payload.eventType === 'DELETE') {
            setSlots(prev => prev.filter(s => s.id !== payload.old.id && s.slot_number !== payload.old.slot_number));
          } else if (payload.eventType === 'INSERT') {
            setSlots(prev => {
              const filtered = prev.filter(s => s.id !== payload.new.id && s.slot_number !== payload.new.slot_number);
              return [...filtered, payload.new].sort((a, b) => (a.slot_number || '').localeCompare(b.slot_number || '', undefined, { numeric: true, sensitivity: 'base' }));
            });
            recordActivityLog(payload.new.slot_number, payload.new.label || (payload.new.status === 1 ? 'Occupied' : 'Empty'), payload.new.status === 1, payload.new.distance, payload.new.last_seen);
          } else if (payload.eventType === 'UPDATE') {
            setSlots(prev => prev.map(s => {
              if (s.id === payload.new.id || s.slot_number === payload.new.slot_number) {
                return { ...s, ...payload.new };
              }
              return s;
            }));
            recordActivityLog(payload.new.slot_number, payload.new.label || (payload.new.status === 1 ? 'Occupied' : 'Empty'), payload.new.status === 1, payload.new.distance, payload.new.last_seen);
          }
        })
        .subscribe();

      // Channel 2: Devices for this client
      const devicesChannel = supabase
        .channel(`client_detail_devices:${clientId}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'devices'
        }, () => {
          fetchClientDevices();
          fetchUnassignedDevices();
        })
        .subscribe();

      // Channel 3: Client record updates
      const clientChannel = supabase
        .channel(`client_detail_client:${clientId}`)
        .on('postgres_changes', {
          event: 'UPDATE',
          schema: 'public',
          table: 'clients',
          filter: `id=eq.${clientId}`
        }, payload => {
          if (payload.new) {
            setClient(prev => ({ ...prev, ...payload.new }));
            if (payload.new.status) setStatus(payload.new.status);
            if (payload.new.broker_url) setBroker(payload.new.broker_url);
            if (payload.new.topic) setTopic(payload.new.topic);
          }
        })
        .subscribe();

      // Channel 4: Realtime Telemetry Broadcast from Backend
      const broadcastChannel = supabase
        .channel(`telemetry_broadcast:${clientId}`)
        .on('broadcast', { event: 'telemetry' }, ({ payload }) => {
          if (payload) {
            const isMaint = Number(payload.status) === 2 || String(payload.label || '').toLowerCase() === 'maintenance';
            const isOcc = !isMaint && Number(payload.status) === 1;
            // Always update slot card visual display unless current slot is in Maintenance and broadcast is raw telemetry
            setSlots(prev => prev.map(s => {
              if (s.slot_number.toLowerCase() === String(payload.slot_number).toLowerCase()) {
                if (Number(s.status) === 2 && !isMaint) {
                  return s; // Preserve Maintenance
                }
                return {
                  ...s,
                  status: isMaint ? 2 : (isOcc ? 1 : 0),
                  label: isMaint ? 'Maintenance' : (payload.label || (isOcc ? 'Occupied' : 'Empty')),
                  distance: isMaint ? '—' : payload.distance,
                  last_seen: payload.timestamp
                };
              }
              return s;
            }));

            // Only record activity log if this was an actual status transition
            if (payload.is_transition !== false) {
              const currentSlot = slots.find(s => s.slot_number.toLowerCase() === String(payload.slot_number).toLowerCase());
              if (!currentSlot || Number(currentSlot.status) !== 2 || isMaint) {
                recordActivityLog(payload.slot_number, payload.label, isOcc, payload.distance, payload.timestamp, payload.status);
              }
            }
          }
        })
        .subscribe();

      return () => {
        supabase.removeChannel(slotsChannel);
        supabase.removeChannel(devicesChannel);
        supabase.removeChannel(clientChannel);
        supabase.removeChannel(broadcastChannel);
      };
    }
  }, [clientId]);

  // Live Real-Time MQTT WebSocket Listener for Admin Activity Log
  useEffect(() => {
    if (!clientId) return;

    const brokerUrl = broker || 'wss://broker.emqx.io:8084/mqtt';
    const mqttId = `parq_admin_detail_${clientId}_${Math.random().toString(16).slice(2, 8)}`;
    let clientMqtt = null;

    try {
      clientMqtt = mqtt.connect(brokerUrl, {
        clientId: mqttId,
        clean: true,
        reconnectPeriod: 4000
      });
      mqttClientRef.current = clientMqtt;

      clientMqtt.on('connect', () => {
        console.log(`[Admin Detail MQTT] Connected to ${brokerUrl}`);
        clientMqtt.subscribe(`parq/${clientId}/#`);
        clientMqtt.subscribe(`parq/+/status`);
        clientMqtt.subscribe(`parq/#`);
      });

      clientMqtt.on('message', (msgTopic, payload) => {
        try {
          const str = payload ? payload.toString().trim() : '';
          let data = {};
          try {
            data = JSON.parse(str);
          } catch {
            const raw = parseInt(str, 10);
            data = { status: isNaN(raw) ? 0 : raw, distance: '—', label: raw === 1 ? 'Occupied' : 'Empty' };
          }

          const msgDevId = data.device_id || data.deviceId || null;
          const msgSlotNum = data.slot_number || data.slot || null;
          const parts = msgTopic.split('/').filter(Boolean);
          const topicIdentifier = parts.length >= 2 ? parts[parts.length - 2] : null;

          // Check relevance for this client:
          const isClientTopic = msgTopic.includes(`/${clientId}/`);
          const matchesDevice = (msgDevId && devices.some(d => d.id.toLowerCase() === msgDevId.toLowerCase())) ||
                                (topicIdentifier && devices.some(d => d.id.toLowerCase() === topicIdentifier.toLowerCase()));
          const matchesSlot = msgSlotNum && slots.some(s => s.slot_number.toLowerCase() === msgSlotNum.toLowerCase());

          if (isClientTopic || matchesDevice || matchesSlot) {
            let resolvedSlot = msgSlotNum;
            if (!resolvedSlot && (msgDevId || topicIdentifier)) {
              const targetId = (msgDevId || topicIdentifier).toLowerCase();
              const slotMatch = slots.find(s => s.device_id && s.device_id.toLowerCase() === targetId);
              if (slotMatch) resolvedSlot = slotMatch.slot_number;
            }
            if (!resolvedSlot && slots.length > 0) {
              resolvedSlot = slots[0].slot_number;
            }
            if (!resolvedSlot) resolvedSlot = 'A1';

            const rawDist = (data.distance !== undefined && data.distance !== null && data.distance !== '' && data.distance !== '—') ? Number(data.distance) : NaN;
            let isOcc = data.status === 1 || data.status === '1' || data.label?.toLowerCase() === 'occupied';
            if (data.status === 0 || data.status === '0' || data.label?.toLowerCase() === 'empty') {
              isOcc = false;
            } else if (!isNaN(rawDist) && rawDist > 0 && rawDist < 350) {
              isOcc = true;
            } else if (!isNaN(rawDist) && rawDist >= 350) {
              isOcc = false;
            }

            const label = data.label || (isOcc ? 'Occupied' : 'Empty');
            const dist = (!isNaN(rawDist) && rawDist > 0) ? String(Math.round(rawDist)) : (data.distance ? String(data.distance) : '—');

            // Always update slot state in memory for live distance and heartbeat freshness
            setSlots(prev => prev.map(s => {
              if (s.slot_number.toLowerCase() === resolvedSlot.toLowerCase()) {
                if (Number(s.status) === 2 || String(s.label || '').toLowerCase() === 'maintenance') {
                  return s; // Preserve Maintenance state against telemetry overwrites
                }
                return { ...s, status: isOcc ? 1 : 0, label, distance: dist, last_seen: new Date().toISOString() };
              }
              return s;
            }));

            // Record activity log ONLY on genuine status transition
            const currentSlotObj = slots.find(s => s.slot_number.toLowerCase() === resolvedSlot.toLowerCase());
            if (!currentSlotObj || (Number(currentSlotObj.status) !== 2 && String(currentSlotObj.label || '').toLowerCase() !== 'maintenance')) {
              recordActivityLog(resolvedSlot, label, isOcc, dist, undefined, isOcc ? 1 : 0);
            }
          }
        } catch (err) {
          console.warn('[Admin Detail MQTT] Error processing message:', err);
        }
      });

      clientMqtt.on('error', (err) => {
        console.warn('[Admin Detail MQTT] Error:', err.message);
      });
    } catch (e) {
      console.warn('[Admin Detail MQTT] Setup failed:', e);
    }

    return () => {
      if (clientMqtt) clientMqtt.end();
    };
  }, [clientId, devices, slots, broker]);

  // Periodic safety refresh every 10 seconds for devices ping/health
  useEffect(() => {
    const timer = setInterval(() => {
      fetchClientSlots();
      fetchClientDevices();
    }, 10000);
    return () => clearInterval(timer);
  }, [clientId]);

  // ==========================================
  // Client Management Handlers
  // ==========================================

  const handleOpenEditClientModal = () => {
    if (!client) return;
    setClientFormName(client.name || '');
    setClientFormEmail(client.email || '');
    setClientFormPhone(client.phone || '');
    setClientFormLocation(client.location || '');
    setClientFormStatus(client.status || 'Connected');
    setModalError('');
    setIsEditClientModalOpen(true);
  };

  const handleSaveClientDetails = async (e) => {
    e.preventDefault();
    if (!clientFormName.trim()) {
      setModalError('Client name is required.');
      return;
    }

    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients/${clientId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          name: clientFormName.trim(),
          email: clientFormEmail.trim(),
          phone: clientFormPhone.trim(),
          location: clientFormLocation.trim(),
          status: clientFormStatus
        })
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to update client');
      }

      const updated = await res.json();
      setClient(prev => ({ ...prev, ...updated }));
      setStatus(updated.status || clientFormStatus);
      setIsEditClientModalOpen(false);
    } catch (err) {
      setModalError(err.message);
    }
  };

  // Open Reset Password confirmation modal
  const handleOpenResetPasswordModal = () => {
    setIsConfirmResetModalOpen(true);
  };

  // Execute password reset after confirmation
  const handleConfirmResetPassword = async () => {
    setIsResettingPassword(true);
    setResetSuccessData(null);
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients/${clientId}/reset-password`, {
        method: 'POST',
        headers
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to reset password');
      }

      const data = await res.json();
      setResetSuccessData(data);
      setIsConfirmResetModalOpen(false);
      setIsResetPasswordModalOpen(true);
    } catch (err) {
      alert(`Error resetting password: ${err.message}`);
    } finally {
      setIsResettingPassword(false);
    }
  };

  // Toggle client status
  const handleToggleClientStatus = async () => {
    const newStatus = status === 'Disabled' ? 'Connected' : 'Disabled';
    const actionDesc = newStatus === 'Disabled' ? 'disable access for' : 're-enable access for';

    if (window.confirm(`Are you sure you want to ${actionDesc} this client?`)) {
      try {
        setStatus(newStatus);
        const headers = await getAuthHeader();
        await fetch(`${API_URL}/clients/${clientId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ status: newStatus })
        });
      } catch (err) {
        console.error('Failed to toggle client status:', err);
      }
    }
  };

  // ==========================================
  // Slot Management Handlers
  // ==========================================

  const handleOpenAddSlotModal = () => {
    setSlotFormNumber('');
    setSlotFormDevice('');
    setSlotFormStatus(0);
    setSlotFormDistance('—');
    setModalError('');
    fetchUnassignedDevices();
    setIsAddSlotModalOpen(true);
  };

  const handleSaveAddSlot = async (e) => {
    e.preventDefault();
    if (!slotFormNumber.trim()) {
      setModalError('Slot ID / Number is required.');
      return;
    }

    const cleanSlotNumber = slotFormNumber.trim().toUpperCase();

    // Check duplicate locally
    if (slots.some(s => s.slot_number?.toUpperCase() === cleanSlotNumber)) {
      setModalError(`Slot "${cleanSlotNumber}" already exists for this client.`);
      return;
    }

    const statusNum = Number(slotFormStatus);
    const isMaint = statusNum === 2;
    const isOcc = !isMaint && statusNum === 1;
    const finalLabel = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');
    const finalDist = isMaint ? '—' : (slotFormDistance || '—');

    try {
      const headers = await getAuthHeader();
      const payload = {
        client_id: clientId,
        slot_number: cleanSlotNumber,
        device_id: slotFormDevice ? slotFormDevice.trim() : null,
        status: statusNum,
        distance: finalDist,
        label: finalLabel
      };

      const res = await fetch(`${API_URL}/clients/${clientId}/slots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to create slot');
      }

      setIsAddSlotModalOpen(false);
      fetchClientSlots();
      fetchClientDevices();
      fetchUnassignedDevices();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const handleOpenEditSlotModal = (slot) => {
    setEditingSlot(slot);
    setSlotFormNumber(slot.slot_number || '');
    setSlotFormDevice(slot.device_id || '');
    setSlotFormStatus(slot.status !== undefined ? slot.status : 0);
    setSlotFormDistance(slot.distance || '—');
    setModalError('');
    fetchUnassignedDevices();
    setIsEditSlotModalOpen(true);
  };

  const handleSaveEditSlot = async (e) => {
    e.preventDefault();
    if (!editingSlot) return;
    if (!slotFormNumber.trim()) {
      setModalError('Slot number is required.');
      return;
    }

    const cleanSlotNumber = slotFormNumber.trim().toUpperCase();

    const statusNum = Number(slotFormStatus);
    const isMaint = statusNum === 2;
    const isOcc = !isMaint && statusNum === 1;
    const finalLabel = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');
    const finalDist = isMaint ? '—' : (slotFormDistance || '—');

    try {
      const headers = await getAuthHeader();
      const slotIdentifier = editingSlot.id || editingSlot.slot_number;
      const payload = {
        slot_number: cleanSlotNumber,
        device_id: slotFormDevice ? slotFormDevice.trim() : null,
        status: statusNum,
        distance: finalDist,
        label: finalLabel
      };

      const res = await fetch(`${API_URL}/clients/${clientId}/slots/${slotIdentifier}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to update slot');
      }

      setIsEditSlotModalOpen(false);
      fetchClientSlots();
      fetchClientDevices();
      fetchUnassignedDevices();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const handleDeleteSlot = async (slot) => {
    const slotNum = slot.slot_number || slot.id;
    if (window.confirm(`Are you sure you want to delete Slot "${slotNum}"?`)) {
      try {
        const headers = await getAuthHeader();
        const slotIdentifier = slot.id || slot.slot_number;
        const res = await fetch(`${API_URL}/clients/${clientId}/slots/${slotIdentifier}`, {
          method: 'DELETE',
          headers
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || 'Failed to delete slot');
        }

        fetchClientSlots();
        fetchClientDevices();
        fetchUnassignedDevices();
      } catch (err) {
        alert(`Error deleting slot: ${err.message}`);
      }
    }
  };

  const handleToggleSlotStatus = async (slot) => {
    // Cycle status: Empty (0) -> Occupied (1) -> Maintenance (2) -> Empty (0)
    const curStatus = Number(slot.status);
    let newStatus = 0;
    let newLabel = 'Empty';
    if (curStatus === 0) {
      newStatus = 1;
      newLabel = 'Occupied';
    } else if (curStatus === 1) {
      newStatus = 2;
      newLabel = 'Maintenance';
    } else {
      newStatus = 0;
      newLabel = 'Empty';
    }

    const newDist = newStatus === 2 ? '—' : (slot.distance || '—');

    // Optimistic UI update
    setSlots(prev => prev.map(s => s.id === slot.id || s.slot_number === slot.slot_number ? {
      ...s,
      status: newStatus,
      label: newLabel,
      distance: newDist,
      last_seen: new Date().toISOString()
    } : s));

    recordActivityLog(slot.slot_number, newLabel, newStatus === 1, newDist, new Date().toISOString(), newStatus);

    try {
      const headers = await getAuthHeader();
      const slotIdentifier = slot.id || slot.slot_number;
      await fetch(`${API_URL}/clients/${clientId}/slots/${slotIdentifier}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          status: newStatus,
          label: newLabel,
          distance: newDist
        })
      });
    } catch (err) {
      console.error('Failed to toggle slot status:', err);
      fetchClientSlots();
    }
  };

  const handleQuickUnassignSlotDevice = async (slot) => {
    if (!slot.device_id) return;
    if (window.confirm(`Unassign sensor "${slot.device_id}" from slot "${slot.slot_number}"?`)) {
      try {
        const headers = await getAuthHeader();
        const slotIdentifier = slot.id || slot.slot_number;
        await fetch(`${API_URL}/clients/${clientId}/slots/${slotIdentifier}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ device_id: null })
        });
        fetchClientSlots();
        fetchClientDevices();
        fetchUnassignedDevices();
      } catch (err) {
        alert(`Failed to unassign device: ${err.message}`);
      }
    }
  };

  // ==========================================
  // Device Management Handlers
  // ==========================================

  const handleOpenRegisterDeviceModal = () => {
    setDeviceFormId('');
    setDeviceFormName('');
    setDeviceFormType('Ultrasonic Slot Sensor');
    setDeviceFormSlot('');
    setDeviceFormStatus('Active');
    setModalError('');
    setIsRegisterDeviceModalOpen(true);
  };

  const handleSaveRegisterDevice = async (e) => {
    e.preventDefault();
    if (!deviceFormId.trim()) {
      setModalError('Device ID is required.');
      return;
    }
    if (!deviceFormName.trim()) {
      setModalError('Device Name is required.');
      return;
    }

    try {
      const headers = await getAuthHeader();
      const payload = {
        id: deviceFormId.trim(),
        name: deviceFormName.trim(),
        type: deviceFormType,
        status: deviceFormStatus,
        slot_number: deviceFormSlot ? deviceFormSlot.trim().toUpperCase() : null
      };

      const res = await fetch(`${API_URL}/clients/${clientId}/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to register device');
      }

      setIsRegisterDeviceModalOpen(false);
      fetchClientSlots();
      fetchClientDevices();
      fetchUnassignedDevices();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const handleOpenAssignExistingModal = () => {
    setSelectedExistingDeviceId('');
    setDeviceFormSlot('');
    setModalError('');
    fetchUnassignedDevices();
    setIsAssignExistingModalOpen(true);
  };

  const handleSaveAssignExisting = async (e) => {
    e.preventDefault();
    if (!selectedExistingDeviceId) {
      setModalError('Please select a device from the unassigned inventory.');
      return;
    }

    try {
      const headers = await getAuthHeader();
      const payload = {
        slot_number: deviceFormSlot ? deviceFormSlot.trim().toUpperCase() : null
      };

      const res = await fetch(`${API_URL}/clients/${clientId}/devices/${selectedExistingDeviceId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to assign device');
      }

      setIsAssignExistingModalOpen(false);
      fetchClientSlots();
      fetchClientDevices();
      fetchUnassignedDevices();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const handleOpenEditDeviceModal = (dev) => {
    setEditingDevice(dev);
    setDeviceFormId(dev.id);
    setDeviceFormName(dev.name || '');
    setDeviceFormType(dev.type || 'Ultrasonic Slot Sensor');
    setDeviceFormSlot(dev.assigned_slot || '');
    setDeviceFormStatus(dev.status || 'Active');
    setModalError('');
    setIsEditDeviceModalOpen(true);
  };

  const handleSaveEditDevice = async (e) => {
    e.preventDefault();
    if (!editingDevice) return;
    if (!deviceFormName.trim()) {
      setModalError('Device Name is required.');
      return;
    }

    try {
      const headers = await getAuthHeader();
      const payload = {
        name: deviceFormName.trim(),
        type: deviceFormType,
        status: deviceFormStatus,
        slot_number: deviceFormSlot ? deviceFormSlot.trim().toUpperCase() : null
      };

      const res = await fetch(`${API_URL}/clients/${clientId}/devices/${editingDevice.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to update device');
      }

      setIsEditDeviceModalOpen(false);
      fetchClientSlots();
      fetchClientDevices();
      fetchUnassignedDevices();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const handleUnassignDeviceFromSlot = async (dev) => {
    if (window.confirm(`Unassign device "${dev.id}" from its current slot?`)) {
      try {
        const headers = await getAuthHeader();
        await fetch(`${API_URL}/clients/${clientId}/devices/${dev.id}/unassign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ scope: 'slot' })
        });
        fetchClientSlots();
        fetchClientDevices();
        fetchUnassignedDevices();
      } catch (err) {
        alert(`Error unassigning device from slot: ${err.message}`);
      }
    }
  };

  const handleUnassignDeviceFromClient = async (dev) => {
    if (window.confirm(`Unassign device "${dev.id}" completely from ${client?.name || clientId}? It will return to the global unassigned inventory.`)) {
      try {
        const headers = await getAuthHeader();
        await fetch(`${API_URL}/clients/${clientId}/devices/${dev.id}/unassign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ scope: 'all' })
        });
        fetchClientSlots();
        fetchClientDevices();
        fetchUnassignedDevices();
      } catch (err) {
        alert(`Error unassigning device: ${err.message}`);
      }
    }
  };

  const handleDeleteDevice = async (dev) => {
    if (window.confirm(`Are you sure you want to permanently delete device "${dev.id}"?`)) {
      try {
        const headers = await getAuthHeader();
        await fetch(`${API_URL}/clients/${clientId}/devices/${dev.id}`, {
          method: 'DELETE',
          headers
        });
        fetchClientSlots();
        fetchClientDevices();
        fetchUnassignedDevices();
      } catch (err) {
        alert(`Error deleting device: ${err.message}`);
      }
    }
  };

  // ==========================================
  // Calculated Metrics & Filtering
  // ==========================================

  const totalSlotsCount = slots.length;
  const maintenanceSlotsCount = slots.filter(s => Number(s.status) === 2 || s.label?.toLowerCase() === 'maintenance').length;
  const occupiedSlotsCount = slots.filter(s => Number(s.status) === 1 && s.label?.toLowerCase() !== 'maintenance').length;
  const emptySlotsCount = slots.filter(s => (Number(s.status) === 0 || !s.status) && s.label?.toLowerCase() !== 'maintenance').length;

  const totalDevicesCount = devices.length;
  const activeDevicesCount = devices.filter(d => d.status === 'Active').length;
  const inactiveDevicesCount = totalDevicesCount - activeDevicesCount;

  const filteredSlots = useMemo(() => {
    return slots.filter(s => {
      const matchSearch = (s.slot_number || '').toLowerCase().includes(slotSearch.toLowerCase()) ||
                          (s.device_id || '').toLowerCase().includes(slotSearch.toLowerCase());
      if (!matchSearch) return false;
      const isMaint = Number(s.status) === 2 || s.label?.toLowerCase() === 'maintenance';
      const isOcc = !isMaint && Number(s.status) === 1;
      if (slotStatusFilter === 'All') return true;
      if (slotStatusFilter === 'Empty') return !isMaint && !isOcc;
      if (slotStatusFilter === 'Occupied') return isOcc;
      if (slotStatusFilter === 'Maintenance') return isMaint;
      return true;
    }).sort((a, b) => {
      const aName = String(a.slot_number || a.name || '');
      const bName = String(b.slot_number || b.name || '');
      return aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [slots, slotSearch, slotStatusFilter]);

  const filteredDevices = useMemo(() => {
    return devices.filter(d => {
      const matchSearch = (d.id || '').toLowerCase().includes(deviceSearch.toLowerCase()) ||
                          (d.name || '').toLowerCase().includes(deviceSearch.toLowerCase()) ||
                          (d.assigned_slot || '').toLowerCase().includes(deviceSearch.toLowerCase());
      if (deviceStatusFilter === 'All') return matchSearch;
      if (deviceStatusFilter === 'Active') return matchSearch && d.status === 'Active';
      if (deviceStatusFilter === 'Inactive') return matchSearch && d.status !== 'Active';
      return matchSearch;
    });
  }, [devices, deviceSearch, deviceStatusFilter]);

  return (
    <>
      {/* Top Breadcrumb & Navigation */}
      <div style={{ marginBottom: '1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <button 
          className="btn-secondary btn" 
          onClick={() => navigate('/clients')} 
          style={{ padding: '0.5rem 1rem', fontSize: '0.85rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <ArrowLeft size={16} /> Back to Clients
        </button>

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button 
            className="btn btn-secondary"
            onClick={handleOpenResetPasswordModal}
            disabled={isResettingPassword}
            style={{ padding: '0.5rem 0.85rem', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <Key size={14} /> Reset Password
          </button>
          <button 
            className="btn btn-secondary"
            onClick={handleOpenEditClientModal}
            style={{ padding: '0.5rem 0.85rem', fontSize: '0.82rem' }}
          >
            <Edit2 size={14} /> Edit Client Info
          </button>
          <a 
            href={userDashboardUrl} 
            target="_blank" 
            rel="noopener noreferrer"
            className="btn btn-primary"
            style={{ padding: '0.5rem 1rem', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <ExternalLink size={14} /> Open Client Dashboard
          </a>
        </div>
      </div>

      {/* Client Header Banner Card */}
      <div className="panel" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.25rem' }}>
              <h1 style={{ fontSize: '1.6rem', fontWeight: 700, margin: 0 }}>
                {client?.name || clientId}
              </h1>
              <span style={{ 
                fontFamily: 'var(--font-mono)', 
                fontSize: '0.8rem', 
                background: 'var(--neutral-bg)', 
                color: 'var(--text-secondary)',
                padding: '0.2rem 0.6rem', 
                borderRadius: '6px',
                border: '1px solid var(--surface-border)'
              }}>
                {clientId}
              </span>
            </div>
            <div style={{ display: 'flex', gap: '1.25rem', color: 'var(--text-secondary)', fontSize: '0.88rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
              <span>✉️ <strong>{client?.email || 'No email specified'}</strong></span>
              {client?.phone && <span>📞 {client.phone}</span>}
              {client?.location && <span>📍 {client.location}</span>}
              <span>🔗 Key: <code style={{ fontFamily: 'var(--font-mono)', color: 'var(--primary-accent)' }}>{activeKey}</code></span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <div className="status-pill">
              <div className={`status-dot ${status === 'Connected' ? 'connected' : status === 'Disabled' ? 'error' : ''}`}></div>
              {status}
            </div>
            <button 
              className="btn btn-secondary" 
              onClick={handleToggleClientStatus}
              title={status === 'Disabled' ? 'Enable Client Access' : 'Disable Client Access'}
              style={{ color: status === 'Disabled' ? '#ef4444' : 'inherit', padding: '0.45rem 0.75rem', fontSize: '0.8rem' }}
            >
              <Power size={14} /> {status === 'Disabled' ? 'Enable Access' : 'Disable Access'}
            </button>
          </div>
        </div>
      </div>

      {/* Tabs Navigation */}
      <div className="tabs-container">
        <button 
          className={`tab-btn ${activeTab === 'overview' ? 'active' : ''}`}
          onClick={() => setActiveTab('overview')}
        >
          <LayoutDashboard size={16} /> Overview
        </button>
        <button 
          className={`tab-btn ${activeTab === 'slots' ? 'active' : ''}`}
          onClick={() => setActiveTab('slots')}
        >
          <CarFront size={16} /> Slots <span className="tab-badge">{totalSlotsCount}</span>
        </button>
        <button 
          className={`tab-btn ${activeTab === 'devices' ? 'active' : ''}`}
          onClick={() => setActiveTab('devices')}
        >
          <Radio size={16} /> Devices <span className="tab-badge">{totalDevicesCount}</span>
        </button>
      </div>

      {/* ======================================================== */}
      {/* TAB 1: OVERVIEW                                          */}
      {/* ======================================================== */}
      {activeTab === 'overview' && (
        <>
          {/* Summary KPI Cards */}
          <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
            <div className="summary-card" onClick={() => setActiveTab('slots')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Total Slots</div>
              <div className="summary-value val-total">{totalSlotsCount}</div>
            </div>
            <div className="summary-card" onClick={() => setActiveTab('slots')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Available Slots</div>
              <div className="summary-value val-empty">{emptySlotsCount}</div>
            </div>
            <div className="summary-card" onClick={() => setActiveTab('slots')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Occupied Slots</div>
              <div className="summary-value val-occupied">{occupiedSlotsCount}</div>
            </div>
            <div className="summary-card" onClick={() => setActiveTab('slots')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Under Maintenance</div>
              <div className="summary-value val-maint">{maintenanceSlotsCount}</div>
            </div>
            <div className="summary-card" onClick={() => setActiveTab('devices')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Assigned Devices</div>
              <div className="summary-value" style={{ color: '#a855f7' }}>{totalDevicesCount}</div>
            </div>
            <div className="summary-card" onClick={() => setActiveTab('devices')} style={{ cursor: 'pointer' }}>
              <div className="summary-label">Active Sensors</div>
              <div className="summary-value" style={{ color: '#3b82f6' }}>{activeDevicesCount}</div>
            </div>
          </div>

          {/* Client Dashboard Dedicated Link Panel */}
          <div className="panel" style={{ border: status === 'Connected' ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid var(--surface-border)' }}>
            <div className="panel-title" style={{ color: status === 'Connected' ? '#16a34a' : 'var(--text-secondary)' }}>
              <ExternalLink size={16} /> Client User Dashboard Link
            </div>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '1rem', lineHeight: '1.5' }}>
              The client accesses their read-only parking availability dashboard via their dedicated unique URL. They can monitor live slots, parking metrics, and real-time occupancy.
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <input 
                className="input-field" 
                readOnly
                value={userDashboardUrl} 
                style={{ 
                  flex: 1, 
                  fontFamily: 'var(--font-mono)', 
                  fontSize: '0.85rem', 
                  color: '#16a34a', 
                  background: 'rgba(34, 197, 94, 0.04)', 
                  borderColor: 'rgba(34, 197, 94, 0.25)', 
                  minWidth: '240px' 
                }}
              />
              <button 
                className="btn btn-secondary" 
                onClick={handleCopyLink} 
                style={{ display: 'inline-flex', gap: '0.5rem', minWidth: '110px' }}
              >
                {copiedUrl ? <Check size={16} color="#16a34a" /> : <Copy size={16} />}
                {copiedUrl ? 'Copied!' : 'Copy Link'}
              </button>
              <a 
                href={userDashboardUrl} 
                target="_blank" 
                rel="noopener noreferrer" 
                className="btn btn-primary"
              >
                <ExternalLink size={16} /> Launch Monitor
              </a>
            </div>
          </div>

          {/* Infrastructure & Telemetry Parameters */}
          <div className="form-row">
            <div className="panel" style={{ flex: 1, marginBottom: 0 }}>
              <div className="panel-title">
                <Settings size={16} /> Client Profile Details
              </div>
              <table style={{ width: '100%', fontSize: '0.88rem' }}>
                <tbody>
                  <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>Client Name</td>
                    <td style={{ padding: '0.6rem 0', fontWeight: 600, textAlign: 'right' }}>{client?.name || clientId}</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>Client ID</td>
                    <td style={{ padding: '0.6rem 0', fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{clientId}</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>Login Email</td>
                    <td style={{ padding: '0.6rem 0', fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{client?.email || '—'}</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>Location</td>
                    <td style={{ padding: '0.6rem 0', textAlign: 'right' }}>{client?.location || '—'}</td>
                  </tr>
                  <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>MQTT Topic</td>
                    <td style={{ padding: '0.6rem 0', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', textAlign: 'right', color: 'var(--primary-accent)' }}>
                      {client?.topic || `parq/${clientId}/+/status`}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ padding: '0.6rem 0', color: 'var(--text-secondary)' }}>Broker URL</td>
                    <td style={{ padding: '0.6rem 0', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', textAlign: 'right' }}>
                      {client?.broker_url || 'wss://broker.emqx.io:8084/mqtt'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="panel" style={{ flex: 1, marginBottom: 0 }}>
              <div className="panel-title">
                <Activity size={16} /> Live Real-Time Activity Log
              </div>
              <ul className="log-list" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                {logs.length === 0 ? (
                  <div className="empty-message" style={{ padding: '1.5rem' }}>Waiting for live device telemetry events...</div>
                ) : (
                  logs.map((log) => {
                    const isMaint = log.isMaint || log.status === 2 || String(log.label || '').toLowerCase() === 'maintenance';
                    const isOcc = !isMaint && (log.isOcc || log.status === 1 || String(log.label || '').toLowerCase() === 'occupied');
                    const eventClass = isMaint ? 'maint' : (isOcc ? 'occ' : 'emp');
                    const displayLabel = isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty');

                    return (
                      <li key={log.id} className="log-item">
                        <span className="l-slot">{log.slotId}</span>
                        <span className={`l-event ${eventClass}`}>
                          {isMaint ? <Wrench size={11} style={{ marginRight: '3px' }} /> : null}
                          {displayLabel}
                        </span>
                        <span className="l-dist">{isMaint ? '—' : (log.dist !== '—' ? `${log.dist} mm` : '—')}</span>
                        <span className="l-time">{log.time}</span>
                      </li>
                    );
                  })
                )}
              </ul>
            </div>
          </div>
        </>
      )}

      {/* ======================================================== */}
      {/* TAB 2: SLOTS MANAGEMENT                                  */}
      {/* ======================================================== */}
      {activeTab === 'slots' && (
        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '1rem' }}>
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                Slots for {client?.name || clientId}
              </h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '0.2rem 0 0' }}>
                Total: <strong>{totalSlotsCount}</strong> slots &nbsp;|&nbsp; 
                Available: <span style={{ color: 'var(--empty-text, #16a34a)', fontWeight: 600 }}>{emptySlotsCount}</span> &nbsp;|&nbsp; 
                Occupied: <span style={{ color: 'var(--occupied-text, #dc2626)', fontWeight: 600 }}>{occupiedSlotsCount}</span> &nbsp;|&nbsp;
                Maintenance: <span style={{ color: 'var(--maint-text, #d97706)', fontWeight: 600 }}>{maintenanceSlotsCount}</span>
              </p>
            </div>

            <button 
              className="btn btn-primary" 
              onClick={handleOpenAddSlotModal}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
              <Plus size={16} /> Add Slot
            </button>
          </div>

          {/* Search & Filter Bar */}
          <div className="filter-bar" style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: '0.75rem', flex: 1, minWidth: '260px' }}>
              <div className="search-wrapper" style={{ flex: 2 }}>
                <Search size={16} />
                <input 
                  className="input-field" 
                  placeholder="Search slot number or assigned device ID..." 
                  value={slotSearch}
                  onChange={e => setSlotSearch(e.target.value)}
                />
              </div>
              <select 
                className="filter-select"
                value={slotStatusFilter}
                onChange={e => setSlotStatusFilter(e.target.value)}
                style={{ flex: 1, minWidth: '130px' }}
              >
                <option value="All">All Statuses</option>
                <option value="Empty">Empty Only</option>
                <option value="Occupied">Occupied Only</option>
                <option value="Maintenance">Maintenance Only</option>
              </select>
            </div>

            {/* View Mode Switcher */}
            <div style={{ 
              display: 'flex', 
              gap: '2px', 
              background: 'var(--neutral-bg)', 
              padding: '3px', 
              borderRadius: '8px', 
              border: '1px solid var(--surface-border)' 
            }}>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setSlotViewMode('cards')}
                title="Cards View"
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '6px',
                  background: slotViewMode === 'cards' ? 'var(--surface-color)' : 'transparent',
                  color: slotViewMode === 'cards' ? 'var(--primary-accent)' : 'var(--text-secondary)',
                  boxShadow: slotViewMode === 'cards' ? '0 1px 3px rgba(0,0,0,0.06)' : 'none'
                }}
              >
                <LayoutGrid size={16} />
              </button>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setSlotViewMode('table')}
                title="Table View"
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '6px',
                  background: slotViewMode === 'table' ? 'var(--surface-color)' : 'transparent',
                  color: slotViewMode === 'table' ? 'var(--primary-accent)' : 'var(--text-secondary)',
                  boxShadow: slotViewMode === 'table' ? '0 1px 3px rgba(0,0,0,0.06)' : 'none'
                }}
              >
                <List size={16} />
              </button>
            </div>
          </div>

          {/* Conditional Rendering: Compact Cards or Detailed Table */}
          {slotViewMode === 'cards' ? (
            <div className="slots-grid">
              {filteredSlots.length === 0 ? (
                <div className="empty-message" style={{ gridColumn: '1 / -1', padding: '3rem' }}>
                  {slots.length === 0 
                    ? `No slots configured for ${client?.name || clientId} yet. Click "+ Add Slot" above to create one.` 
                    : 'No slots match the search query.'}
                </div>
              ) : (
                filteredSlots.map(s => {
                  const isMaint = Number(s.status) === 2 || s.label?.toLowerCase() === 'maintenance';
                  const isOcc = !isMaint && Number(s.status) === 1;
                  const dist = isMaint ? '—' : ((s.distance !== undefined && s.distance !== null && s.distance !== '—' && s.distance !== '') ? `${s.distance} mm` : '—');
                  const timeStr = s.last_seen ? new Date(s.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Never';
                  const badgeClass = isMaint ? 'maintenance' : (isOcc ? 'occupied' : 'empty');
                  const cardClass = isMaint ? 'slot-card maintenance' : 'slot-card';

                  return (
                    <div key={s.id || s.slot_number} className={cardClass}>
                      <div className="slot-card-header">
                        <span className="slot-card-number">{s.slot_number}</span>
                        <button
                          onClick={() => handleToggleSlotStatus(s)}
                          className={`badge ${badgeClass}`}
                          style={{ cursor: 'pointer', border: 'none' }}
                          title="Click to toggle status: Empty -> Occupied -> Maintenance"
                        >
                          {isMaint ? <Wrench size={12} /> : (isOcc ? <AlertCircle size={12} /> : <CheckCircle2 size={12} />)}
                          {isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty')}
                        </button>
                      </div>

                      <div className="slot-card-meta">
                        <div className="slot-card-meta-row">
                          <span>Device:</span>
                          <span style={{ 
                            fontFamily: 'var(--font-mono)', 
                            fontWeight: 600, 
                            color: s.device_id ? '#a855f7' : 'var(--text-secondary)',
                            fontSize: '0.78rem'
                          }}>
                            {s.device_id || 'Unassigned'}
                          </span>
                        </div>
                        <div className="slot-card-meta-row">
                          <span>Distance:</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500 }}>{dist}</span>
                        </div>
                        <div className="slot-card-meta-row">
                          <span>Last Seen:</span>
                          <span style={{ fontSize: '0.75rem' }}>{timeStr}</span>
                        </div>
                      </div>

                      <div className="slot-card-actions">
                        <button 
                          className="btn-icon" 
                          onClick={() => handleOpenEditSlotModal(s)} 
                          title="Edit Slot"
                        >
                          <Edit2 size={14} />
                        </button>
                        <button 
                          className="btn-icon btn-danger-text" 
                          onClick={() => handleDeleteSlot(s)} 
                          title="Delete Slot"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Slot Number</th>
                  <th>Status</th>
                  <th>Assigned Device</th>
                  <th>Distance</th>
                  <th>Last Seen</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredSlots.length === 0 ? (
                  <tr>
                    <td colSpan="6">
                      <div className="empty-message">
                        {slots.length === 0 
                          ? `No slots configured for ${client?.name || clientId} yet. Click "+ Add Slot" above to create one.` 
                          : 'No slots match the search query.'}
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredSlots.map(s => {
                    const isMaint = Number(s.status) === 2 || s.label?.toLowerCase() === 'maintenance';
                    const isOcc = !isMaint && Number(s.status) === 1;
                    const dist = isMaint ? '—' : ((s.distance !== undefined && s.distance !== null && s.distance !== '—' && s.distance !== '') ? `${s.distance} mm` : '—');
                    const timeStr = s.last_seen ? new Date(s.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Never';
                    const badgeClass = isMaint ? 'maintenance' : (isOcc ? 'occupied' : 'empty');

                    return (
                      <tr key={s.id || s.slot_number} style={isMaint ? { background: 'rgba(245, 158, 11, 0.03)' } : {}}>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.95rem' }}>
                          {s.slot_number}
                        </td>
                        <td>
                          <button
                            onClick={() => handleToggleSlotStatus(s)}
                            className={`badge ${badgeClass}`}
                            style={{ cursor: 'pointer', border: 'none', textAlign: 'left', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                            title="Click to toggle status: Empty -> Occupied -> Maintenance"
                          >
                            {isMaint ? <Wrench size={13} /> : (isOcc ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />)}
                            {isMaint ? 'Maintenance' : (isOcc ? 'Occupied' : 'Empty')}
                          </button>
                        </td>
                        <td>
                          {s.device_id ? (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                              <span 
                                className="badge" 
                                style={{ 
                                  fontFamily: 'var(--font-mono)', 
                                  fontSize: '0.78rem', 
                                  color: '#a855f7', 
                                  background: 'rgba(168, 85, 247, 0.08)', 
                                  borderColor: 'rgba(168, 85, 247, 0.25)', 
                                  padding: '0.25rem 0.55rem' 
                                }}
                              >
                                <Cpu size={12} style={{ marginRight: '0.25rem' }} />
                                {s.device_id}
                              </span>
                              <button 
                                className="btn-icon btn-danger-text" 
                                onClick={() => handleQuickUnassignSlotDevice(s)} 
                                title="Unassign device from this slot"
                              >
                                <Unlink size={13} />
                              </button>
                            </div>
                          ) : (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                Unassigned
                              </span>
                              <button 
                                className="btn-icon" 
                                onClick={() => handleOpenEditSlotModal(s)} 
                                title="Assign a device to this slot"
                                style={{ color: 'var(--primary-accent)' }}
                              >
                                <Link size={13} />
                              </button>
                            </div>
                          )}
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{dist}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                          {timeStr}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                            <button 
                              className="btn-icon" 
                              onClick={() => handleOpenEditSlotModal(s)} 
                              title="Edit Slot"
                            >
                              <Edit2 size={15} />
                            </button>
                            <button 
                              className="btn-icon btn-danger-text" 
                              onClick={() => handleDeleteSlot(s)} 
                              title="Delete Slot"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* TAB 3: DEVICES MANAGEMENT                                */}
      {/* ======================================================== */}
      {activeTab === 'devices' && (
        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '1rem' }}>
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                Devices Assigned to {client?.name || clientId}
              </h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '0.2rem 0 0' }}>
                Total: <strong>{totalDevicesCount}</strong> devices &nbsp;|&nbsp; 
                Active: <span style={{ color: '#16a34a', fontWeight: 600 }}>{activeDevicesCount}</span> &nbsp;|&nbsp; 
                Inactive: <span style={{ color: 'var(--text-secondary)' }}>{inactiveDevicesCount}</span>
              </p>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button 
                className="btn btn-secondary" 
                onClick={handleOpenAssignExistingModal}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}
              >
                <Link size={15} /> Assign Existing Device ({unassignedDevices.length} available)
              </button>
              <button 
                className="btn btn-primary" 
                onClick={handleOpenRegisterDeviceModal}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem' }}
              >
                <Plus size={15} /> Register Device
              </button>
            </div>
          </div>

          {/* Search & Filter */}
          <div className="filter-bar" style={{ marginBottom: '1rem' }}>
            <div className="search-wrapper" style={{ flex: 2 }}>
              <Search size={16} />
              <input 
                className="input-field" 
                placeholder="Search device ID, name, or assigned slot..." 
                value={deviceSearch}
                onChange={e => setDeviceSearch(e.target.value)}
              />
            </div>
            <select 
              className="filter-select"
              value={deviceStatusFilter}
              onChange={e => setDeviceStatusFilter(e.target.value)}
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active Only</option>
              <option value="Inactive">Inactive Only</option>
            </select>
          </div>

          {/* Devices Table */}
          <table className="data-table">
            <thead>
              <tr>
                <th>Device ID</th>
                <th>Device Name</th>
                <th>Sensor Type</th>
                <th>Status</th>
                <th>Assigned Slot</th>
                <th>Last Ping</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredDevices.length === 0 ? (
                <tr>
                  <td colSpan="7">
                    <div className="empty-message">
                      {devices.length === 0 
                        ? `No hardware devices assigned to ${client?.name || clientId}. Click "Register Device" or "Assign Existing Device" to add one.` 
                        : 'No devices match the search query.'}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredDevices.map(d => {
                  const isActive = d.status === 'Active';
                  const pingTime = d.last_ping ? new Date(d.last_ping).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Never';

                  return (
                    <tr key={d.id}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem' }}>
                        {d.id}
                      </td>
                      <td style={{ fontWeight: 600 }}>{d.name || 'Unnamed Sensor'}</td>
                      <td style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{d.type || 'Ultrasonic Slot Sensor'}</td>
                      <td>
                        <span className={`badge ${isActive ? 'empty' : 'neutral'}`}>
                          <span style={{ 
                            width: 6, 
                            height: 6, 
                            borderRadius: '50%', 
                            background: isActive ? '#10b981' : '#94a3b8',
                            display: 'inline-block',
                            marginRight: 4
                          }}></span>
                          {d.status || 'Active'}
                        </span>
                      </td>
                      <td>
                        {d.assigned_slot ? (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span 
                              className="badge" 
                              style={{ 
                                fontFamily: 'var(--font-mono)', 
                                fontWeight: 700, 
                                fontSize: '0.8rem', 
                                color: 'var(--primary-accent)', 
                                background: 'rgba(59, 130, 246, 0.08)', 
                                borderColor: 'rgba(59, 130, 246, 0.25)', 
                                padding: '0.25rem 0.55rem' 
                              }}
                            >
                              <CarFront size={12} style={{ marginRight: '0.25rem' }} />
                              {d.assigned_slot}
                            </span>
                            <button 
                              className="btn-icon" 
                              onClick={() => handleUnassignDeviceFromSlot(d)} 
                              title="Unassign device from slot"
                              style={{ color: '#ef4444' }}
                            >
                              <Unlink size={13} />
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                              Unassigned
                            </span>
                            <button 
                              className="btn-icon" 
                              onClick={() => handleOpenEditDeviceModal(d)} 
                              title="Assign to a slot"
                              style={{ color: 'var(--primary-accent)' }}
                            >
                              <Link size={13} />
                            </button>
                          </div>
                        )}
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                        {pingTime}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                          <button 
                            className="btn-icon" 
                            onClick={() => handleOpenEditDeviceModal(d)} 
                            title="Edit Device / Change Slot"
                          >
                            <Edit2 size={15} />
                          </button>
                          <button 
                            className="btn-icon" 
                            onClick={() => handleUnassignDeviceFromClient(d)} 
                            title="Unassign from Client (Move to Unassigned Inventory)"
                            style={{ color: '#f59e0b' }}
                          >
                            <Unlink size={15} />
                          </button>
                          <button 
                            className="btn-icon btn-danger-text" 
                            onClick={() => handleDeleteDevice(d)} 
                            title="Permanently Delete Device"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: ADD SLOT (Requirement #4)                         */}
      {/* ======================================================== */}
      {isAddSlotModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <CarFront size={18} style={{ color: 'var(--primary-accent)' }} /> Add Parking Slot
              </h3>
              <button className="modal-close" onClick={() => setIsAddSlotModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveAddSlot} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Slot ID / Slot Number <span className="req">*</span></label>
                <input 
                  type="text" 
                  className="input-field" 
                  placeholder="e.g. A1, A2, B01" 
                  value={slotFormNumber}
                  onChange={e => setSlotFormNumber(e.target.value)}
                  style={{ textTransform: 'uppercase', fontFamily: 'var(--font-mono)' }}
                  required
                />
              </div>

              <div className="form-group">
                <label>Assign Hardware Device (Optional)</label>
                <select 
                  className="filter-select"
                  value={slotFormDevice}
                  onChange={e => setSlotFormDevice(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="">-- None (Unassigned) --</option>
                  
                  {/* Current client's devices not assigned to other slots */}
                  {devices.length > 0 && (
                    <optgroup label={`${client?.name || clientId}'s Devices`}>
                      {devices.map(d => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.id}) {d.assigned_slot ? `[Currently: ${d.assigned_slot}]` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}

                  {/* Unassigned devices from inventory */}
                  {unassignedDevices.length > 0 && (
                    <optgroup label="Unassigned Inventory Devices">
                      {unassignedDevices.map(d => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.id})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div className="form-group">
                <label>Initial Status</label>
                <select 
                  className="filter-select"
                  value={slotFormStatus}
                  onChange={e => setSlotFormStatus(Number(e.target.value))}
                  style={{ width: '100%' }}
                >
                  <option value={0}>Empty (0)</option>
                  <option value={1}>Occupied (1)</option>
                  <option value={2}>Maintenance (2)</option>
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAddSlotModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  <Plus size={16} /> Create Slot
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: EDIT SLOT                                         */}
      {/* ======================================================== */}
      {isEditSlotModalOpen && editingSlot && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Edit2 size={18} style={{ color: 'var(--primary-accent)' }} /> Edit Slot: {editingSlot.slot_number}
              </h3>
              <button className="modal-close" onClick={() => setIsEditSlotModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEditSlot} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Slot Number / ID <span className="req">*</span></label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={slotFormNumber}
                  onChange={e => setSlotFormNumber(e.target.value)}
                  style={{ textTransform: 'uppercase', fontFamily: 'var(--font-mono)' }}
                  required
                />
              </div>

              <div className="form-group">
                <label>Assigned Device</label>
                <select 
                  className="filter-select"
                  value={slotFormDevice}
                  onChange={e => setSlotFormDevice(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="">-- None (Unassigned) --</option>
                  {devices.length > 0 && (
                    <optgroup label={`${client?.name || clientId}'s Devices`}>
                      {devices.map(d => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.id}) {d.assigned_slot && d.assigned_slot !== editingSlot.slot_number ? `[Slot: ${d.assigned_slot}]` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {unassignedDevices.length > 0 && (
                    <optgroup label="Available Inventory Devices">
                      {unassignedDevices.map(d => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.id})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div className="form-group">
                <label>Status</label>
                <select 
                  className="filter-select"
                  value={slotFormStatus}
                  onChange={e => setSlotFormStatus(Number(e.target.value))}
                  style={{ width: '100%' }}
                >
                  <option value={0}>Empty (0)</option>
                  <option value={1}>Occupied (1)</option>
                  <option value={2}>Maintenance (2)</option>
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsEditSlotModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: REGISTER NEW DEVICE                               */}
      {/* ======================================================== */}
      {isRegisterDeviceModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Cpu size={18} style={{ color: 'var(--primary-accent)' }} /> Register Device for {client?.name || clientId}
              </h3>
              <button className="modal-close" onClick={() => setIsRegisterDeviceModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveRegisterDevice} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Device ID <span className="req">*</span> (Hardware Identifier)</label>
                <input 
                  type="text" 
                  className="input-field" 
                  placeholder="e.g. ESP32_PRO_02" 
                  value={deviceFormId}
                  onChange={e => setDeviceFormId(e.target.value)}
                  style={{ fontFamily: 'var(--font-mono)' }}
                  required
                />
              </div>

              <div className="form-group">
                <label>Device Name <span className="req">*</span></label>
                <input 
                  type="text" 
                  className="input-field" 
                  placeholder="e.g. ICEM Parking Sensor" 
                  value={deviceFormName}
                  onChange={e => setDeviceFormName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Sensor Type</label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={deviceFormType}
                  onChange={e => setDeviceFormType(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>Initial Slot Assignment (Optional)</label>
                <select 
                  className="filter-select"
                  value={deviceFormSlot}
                  onChange={e => setDeviceFormSlot(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="">-- None (Unassigned) --</option>
                  {slots.map(s => (
                    <option key={s.id || s.slot_number} value={s.slot_number}>
                      {s.slot_number} {s.device_id ? `(Current device: ${s.device_id})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label>Device Status</label>
                <select 
                  className="filter-select"
                  value={deviceFormStatus}
                  onChange={e => setDeviceFormStatus(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsRegisterDeviceModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  <Plus size={16} /> Register Device
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: ASSIGN EXISTING DEVICE                            */}
      {/* ======================================================== */}
      {isAssignExistingModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Link size={18} style={{ color: 'var(--primary-accent)' }} /> Assign Device to {client?.name || clientId}
              </h3>
              <button className="modal-close" onClick={() => setIsAssignExistingModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveAssignExisting} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Select Unassigned Hardware Device <span className="req">*</span></label>
                <select 
                  className="filter-select"
                  value={selectedExistingDeviceId}
                  onChange={e => setSelectedExistingDeviceId(e.target.value)}
                  style={{ width: '100%' }}
                  required
                >
                  <option value="">-- Choose device from inventory --</option>
                  {unassignedDevices.length === 0 ? (
                    <option disabled value="">No unassigned devices in inventory</option>
                  ) : (
                    unassignedDevices.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.id}) - {d.type}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="form-group">
                <label>Assign to Slot (Optional)</label>
                <select 
                  className="filter-select"
                  value={deviceFormSlot}
                  onChange={e => setDeviceFormSlot(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="">-- None (Unassigned) --</option>
                  {slots.map(s => (
                    <option key={s.id || s.slot_number} value={s.slot_number}>
                      {s.slot_number} {s.device_id ? `(Current device: ${s.device_id})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAssignExistingModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={unassignedDevices.length === 0}>
                  <Link size={16} /> Assign to Client
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: EDIT DEVICE                                       */}
      {/* ======================================================== */}
      {isEditDeviceModalOpen && editingDevice && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Edit2 size={18} style={{ color: 'var(--primary-accent)' }} /> Edit Device: {editingDevice.id}
              </h3>
              <button className="modal-close" onClick={() => setIsEditDeviceModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEditDevice} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Device ID</label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={editingDevice.id} 
                  disabled 
                  style={{ opacity: 0.7, fontFamily: 'var(--font-mono)' }} 
                />
              </div>

              <div className="form-group">
                <label>Device Name <span className="req">*</span></label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={deviceFormName}
                  onChange={e => setDeviceFormName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Sensor Type</label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={deviceFormType}
                  onChange={e => setDeviceFormType(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>Assigned Slot</label>
                <select 
                  className="filter-select"
                  value={deviceFormSlot}
                  onChange={e => setDeviceFormSlot(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="">-- None (Unassigned) --</option>
                  {slots.map(s => (
                    <option key={s.id || s.slot_number} value={s.slot_number}>
                      {s.slot_number} {s.device_id && s.device_id !== editingDevice.id ? `(Current device: ${s.device_id})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label>Device Status</label>
                <select 
                  className="filter-select"
                  value={deviceFormStatus}
                  onChange={e => setDeviceFormStatus(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsEditDeviceModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: EDIT CLIENT INFO (Requirement #3)                  */}
      {/* ======================================================== */}
      {isEditClientModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Edit2 size={18} style={{ color: 'var(--primary-accent)' }} /> Edit Client Information
              </h3>
              <button className="modal-close" onClick={() => setIsEditClientModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveClientDetails} className="auth-form">
              {modalError && (
                <div className="auth-error">
                  <AlertCircle size={16} /> {modalError}
                </div>
              )}

              <div className="form-group">
                <label>Organization / Client Name <span className="req">*</span></label>
                <input 
                  type="text" 
                  className="input-field" 
                  value={clientFormName}
                  onChange={e => setClientFormName(e.target.value)}
                  placeholder="e.g. ICEM"
                  required
                />
              </div>

              <div className="form-group">
                <label>Login Email <span className="req">*</span></label>
                <input 
                  type="email" 
                  className="input-field" 
                  value={clientFormEmail}
                  onChange={e => setClientFormEmail(e.target.value)}
                  placeholder="client@icem.com"
                  required
                />
              </div>

              <div className="form-grid-2">
                <div className="form-group">
                  <label>Phone Number</label>
                  <input 
                    type="text" 
                    className="input-field" 
                    value={clientFormPhone}
                    onChange={e => setClientFormPhone(e.target.value)}
                    placeholder="+1 555-0199"
                  />
                </div>

                <div className="form-group">
                  <label>Location / Facility</label>
                  <input 
                    type="text" 
                    className="input-field" 
                    value={clientFormLocation}
                    onChange={e => setClientFormLocation(e.target.value)}
                    placeholder="Pune Campus"
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Access Status</label>
                <select 
                  className="filter-select"
                  value={clientFormStatus}
                  onChange={e => setClientFormStatus(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="Connected">Connected (Active)</option>
                  <option value="Disabled">Disabled (Suspended)</option>
                </select>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsEditClientModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: RESET CLIENT PASSWORD CONFIRMATION                 */}
      {/* ======================================================== */}
      {isConfirmResetModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Key size={18} style={{ color: 'var(--primary-accent)' }} /> Reset Client Password?
              </h3>
              <button 
                className="modal-close" 
                onClick={() => setIsConfirmResetModalOpen(false)}
                disabled={isResettingPassword}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '0.5rem 0' }}>
              <div style={{ 
                background: 'var(--bg-card)', 
                border: '1px solid var(--surface-border)', 
                borderRadius: '8px', 
                padding: '0.85rem 1rem', 
                marginBottom: '1rem' 
              }}>
                <div style={{ marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Client Name: </span>
                  <strong>{client?.name || clientId}</strong>
                </div>
                <div style={{ fontSize: '0.85rem' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Client Email: </span>
                  <code style={{ fontFamily: 'var(--font-mono)' }}>{client?.email || 'No email specified'}</code>
                </div>
              </div>

              <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', lineHeight: '1.5', marginBottom: '1.25rem' }}>
                This will invalidate the client's current password and generate a new temporary password.
              </p>

              <div className="modal-footer" style={{ borderTop: 'none', padding: 0, display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                <button 
                  type="button" 
                  className="btn btn-secondary" 
                  onClick={() => setIsConfirmResetModalOpen(false)}
                  disabled={isResettingPassword}
                >
                  Cancel
                </button>
                <button 
                  type="button" 
                  className="btn btn-primary" 
                  onClick={handleConfirmResetPassword}
                  disabled={isResettingPassword}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                >
                  {isResettingPassword ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}
                  {isResettingPassword ? 'Resetting...' : 'Reset Password'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL: RESET PASSWORD SUCCESS                            */}
      {/* ======================================================== */}
      {isResetPasswordModalOpen && resetSuccessData && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#16a34a' }}>
                <CheckCircle2 size={20} /> Password Reset Successfully
              </h3>
              <button 
                className="modal-close" 
                onClick={() => {
                  setIsResetPasswordModalOpen(false);
                  setResetSuccessData(null);
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '0.5rem 0' }}>
              <div style={{ 
                background: 'var(--bg-card)', 
                padding: '1.25rem', 
                borderRadius: '10px', 
                border: '1px solid var(--surface-border)', 
                marginBottom: '1rem', 
                display: 'flex', 
                flexDirection: 'column', 
                gap: '1rem' 
              }}>
                <div>
                  <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)', marginBottom: '0.25rem' }}>
                    Login Email:
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                    {resetSuccessData.email}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)', marginBottom: '0.25rem' }}>
                    New Temporary Password:
                  </div>
                  <div style={{ 
                    fontFamily: 'var(--font-mono)', 
                    fontSize: '1.15rem', 
                    fontWeight: 700, 
                    color: '#22c55e', 
                    background: 'var(--surface-color)', 
                    padding: '0.5rem 0.75rem', 
                    borderRadius: '6px', 
                    border: '1px solid var(--surface-border)',
                    letterSpacing: '0.05em' 
                  }}>
                    {resetSuccessData.new_password}
                  </div>
                </div>
              </div>

              <div style={{ 
                background: 'rgba(234, 179, 8, 0.1)', 
                border: '1px solid rgba(234, 179, 8, 0.3)', 
                borderRadius: '8px', 
                padding: '0.75rem 1rem', 
                color: '#eab308', 
                fontSize: '0.85rem', 
                fontWeight: 500, 
                display: 'flex', 
                alignItems: 'center', 
                gap: '0.5rem',
                marginBottom: '1.25rem'
              }}>
                <AlertCircle size={16} style={{ flexShrink: 0 }} />
                <span>Save or copy this password now. It will not be shown again.</span>
              </div>

              <div className="modal-footer" style={{ borderTop: 'none', padding: 0, display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                <button 
                  type="button" 
                  className="btn btn-secondary"
                  onClick={() => {
                    const text = `Login Email:\n${resetSuccessData.email}\n\nNew Temporary Password:\n${resetSuccessData.new_password}\n\nClient Dashboard URL:\n${userDashboardUrl}`;
                    navigator.clipboard.writeText(text);
                    setCopiedResetCreds(true);
                    setTimeout(() => setCopiedResetCreds(false), 2000);
                  }}
                >
                  {copiedResetCreds ? <Check size={14} color="#16a34a" /> : <Copy size={14} />}
                  {copiedResetCreds ? 'Copied!' : 'Copy Credentials'}
                </button>
                <button 
                  type="button" 
                  className="btn btn-primary" 
                  onClick={() => {
                    setIsResetPasswordModalOpen(false);
                    setResetSuccessData(null);
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
