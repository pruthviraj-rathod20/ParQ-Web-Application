import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import mqtt from 'mqtt';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { useAuth } from '../context/AuthContext';
import { 
  Settings, 
  Activity, 
  Plus, 
  Trash2, 
  Radio, 
  LogOut, 
  AlertCircle,
  ArrowLeft,
  Copy,
  Check,
  ExternalLink
} from 'lucide-react';

export default function ClientDetail() {
  const { clientId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

  // Make local storage keys specific to this client (for fallback)
  const brokerKey = `parq_broker_${clientId}`;
  const topicKey = `parq_topic_${clientId}`;
  const statusKey = `parq_broker_status_${clientId}`;
  const slotsKey = `parq_slots_${clientId}`;

  const [broker, setBroker] = useState('wss://broker.emqx.io:8084/mqtt');
  const [topic, setTopic] = useState(`parq/${clientId}/+/status`);
  const [status, setStatus] = useState('Disconnected');
  const [client, setClient] = useState(null);
  const [clientToken, setClientToken] = useState(null);
  const [slots, setSlots] = useState({});
  const [logs, setLogs] = useState([]);
  const [newSlotId, setNewSlotId] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const [copied, setCopied] = useState(false);
  const [unassignedDevices, setUnassignedDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');

  const fetchUnassignedDevices = async () => {
    try {
      const headers = { 'Authorization': `Bearer ${user?.token || ''}` };
      const res = await fetch(`${API_URL}/devices?unassigned=true`, { headers });
      if (res.ok) {
        const data = await res.json();
        setUnassignedDevices(data);
      }
    } catch (err) {
      console.warn('Failed to fetch unassigned devices:', err);
    }
  };

  // Generate unique user dashboard link dynamically using token
  const userDashboardBase = import.meta.env.VITE_USER_DASHBOARD_URL 
    ? import.meta.env.VITE_USER_DASHBOARD_URL.replace(/\/$/, '')
    : `${window.location.protocol}//${window.location.hostname}:5174`;
  // Fallback to clientId if token is not yet loaded or doesn't exist
  const queryParam = clientToken ? `?token=${clientToken}` : `?clientId=${clientId}`;
  const userDashboardUrl = `${userDashboardBase}/${queryParam}`;

  const handleCopyLink = () => {
    navigator.clipboard.writeText(userDashboardUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Initial connection check and setup
  useEffect(() => {
    fetchUnassignedDevices();
    if (isSupabaseConfigured) {
      // 1. Fetch client config
      const fetchClientConfig = async () => {
        try {
          const headers = { 'Authorization': `Bearer ${user?.token || ''}` };
          const res = await fetch(`${API_URL}/clients`, { headers });
          if (res.ok) {
            const data = await res.json();
            const currentClient = data.find(c => c.id === clientId);
            if (currentClient) {
              setBroker(currentClient.broker_url || 'wss://broker.emqx.io:8084/mqtt');
              setTopic(currentClient.topic || `parq/${clientId}/+/status`);
              setStatus(currentClient.status || 'Disconnected');
              if (currentClient.dashboard_token) {
                setClientToken(currentClient.dashboard_token);
              }
            }
          }

          // 2. Fetch existing slots
          const slotsRes = await fetch(`${API_URL}/slots?client_id=${clientId}`, { headers });
          if (slotsRes.ok) {
            const slotsData = await slotsRes.json();
            const slotsMap = {};
            slotsData.forEach(s => {
              const isOcc = s.status === 1;
              const dist = (s.distance !== undefined && s.distance !== null && s.distance !== '—' && s.distance !== '') ? String(s.distance) : '—';
              const label = s.label || (isOcc ? 'Occupied' : 'Empty');
              const timeStr = s.last_seen ? new Date(s.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Never';
              slotsMap[s.slot_number] = {
                id: s.id,
                slot_number: s.slot_number,
                status: isOcc ? 1 : 0,
                distance: dist,
                label: label,
                device_id: s.device_id || null,
                lastSeen: timeStr
              };
            });
            setSlots(slotsMap);
          }
        } catch (err) {
          console.warn('Backend API connection failed, using local storage fallback:', err);
        }
      };

      fetchClientConfig();

      // 3. Subscribe to real-time updates for Slots in Supabase
      const channel = supabase
        .channel(`public:slots:client_id=eq.${clientId}`)
        .on('postgres_changes', { 
          event: '*', 
          schema: 'public', 
          table: 'slots', 
          filter: `client_id=eq.${clientId}` 
        }, payload => {
          const updatedSlot = payload.new;
          const deletedSlot = payload.old;
          
          if (payload.eventType === 'DELETE') {
            setSlots(prev => {
              const copy = { ...prev };
              // Supabase Postgres changes DELETE only contains primary key id in payload.old
              const entry = Object.entries(copy).find(([k, v]) => v.id === deletedSlot.id || k === deletedSlot.slot_number);
              if (entry) {
                delete copy[entry[0]];
              } else if (deletedSlot.slot_number) {
                delete copy[deletedSlot.slot_number];
              }
              return copy;
            });
          } else if (updatedSlot && updatedSlot.slot_number) {
            const isOcc = updatedSlot.status === 1;
            const dist = (updatedSlot.distance !== undefined && updatedSlot.distance !== null && updatedSlot.distance !== '—' && updatedSlot.distance !== '') ? String(updatedSlot.distance) : '—';
            const label = updatedSlot.label || (isOcc ? 'Occupied' : 'Empty');
            const timeStr = updatedSlot.last_seen ? new Date(updatedSlot.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Just now';

            setSlots(prev => ({
              ...prev,
              [updatedSlot.slot_number]: {
                id: updatedSlot.id,
                slot_number: updatedSlot.slot_number,
                status: isOcc ? 1 : 0,
                distance: dist,
                label: label,
                device_id: updatedSlot.device_id || null,
                lastSeen: timeStr
              }
            }));
            
            // Add live log entry
            addLog(updatedSlot.slot_number, label, isOcc, dist);
          }
        })
        .subscribe();

      // 4. Subscribe to client status changes
      const clientChannel = supabase
        .channel(`public:clients:id=eq.${clientId}`)
        .on('postgres_changes', {
          event: 'UPDATE',
          schema: 'public',
          table: 'clients',
          filter: `id=eq.${clientId}`
        }, payload => {
          if (payload.new && payload.new.status) {
            setStatus(payload.new.status);
          }
        })
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
        supabase.removeChannel(clientChannel);
      };
    } else {
      // Local Storage Fallback Mode
      setBroker(localStorage.getItem(brokerKey) || 'wss://broker.emqx.io:8084/mqtt');
      setTopic(localStorage.getItem(topicKey) || `parq/${clientId}/+/status`);
      
      const savedSlots = localStorage.getItem(slotsKey);
      if (savedSlots) {
        setSlots(JSON.parse(savedSlots));
      }

      const savedStatus = localStorage.getItem(statusKey);
      if (savedStatus === 'connected') {
        connectToBroker(localStorage.getItem(brokerKey), localStorage.getItem(topicKey));
      }
      
      return () => {
        if (client) {
          client.end();
        }
      };
    }
    // eslint-disable-next-line
  }, [clientId, user?.token]); 

  // Sync slots to localStorage only in fallback mode
  useEffect(() => {
    if (!isSupabaseConfigured) {
      localStorage.setItem(slotsKey, JSON.stringify(slots));
    }
  }, [slots, slotsKey]);

  const nowTime = () => {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const slotIdFromTopic = (t) => {
    const parts = t.split('/');
    return parts.length >= 2 ? parts[parts.length - 2] : t;
  };

  const addLog = (slotId, label, isOcc, dist) => {
    setLogs(prev => {
      const newLog = { id: Date.now(), slotId, label, isOcc, dist, time: nowTime() };
      return [newLog, ...prev].slice(0, 30);
    });
  };

  const handleMessage = (topic, payload) => {
    const slotId = slotIdFromTopic(topic);
    let data = {};
    try {
      data = JSON.parse(payload.toString());
    } catch {
      const raw = parseInt(payload.toString());
      data = { status: isNaN(raw) ? 0 : raw, distance: '—', label: raw === 1 ? 'Occupied' : 'Empty' };
    }

    const isOcc = data.status === 1;
    const label = data.label || (isOcc ? 'Occupied' : 'Empty');
    const dist = data.distance !== undefined ? data.distance : '—';

    setSlots(prev => ({
      ...prev,
      [slotId]: { status: data.status, distance: dist, label, lastSeen: nowTime() }
    }));
    addLog(slotId, label, isOcc, dist);
  };

  const connectToBroker = (bUrl, bTopic) => {
    setIsLoading(true);
    setStatus('Connecting...');
    
    if (client) {
      client.end();
    }

    const mqttClientId = `parq_admin_${clientId}_${Math.random().toString(16).slice(2, 8)}`;
    const mqttClient = mqtt.connect(bUrl, { clientId: mqttClientId, clean: true, reconnectPeriod: 3000 });

    mqttClient.on('connect', () => {
      setStatus('Connected');
      localStorage.setItem(statusKey, 'connected');
      mqttClient.subscribe(bTopic);
      setIsLoading(false);
    });

    mqttClient.on('message', handleMessage);
    
    mqttClient.on('error', (err) => {
      setStatus(`Error: ${err.message}`);
      setIsLoading(false);
    });
    
    mqttClient.on('reconnect', () => setStatus('Reconnecting...'));
    
    mqttClient.on('offline', () => {
      setStatus('Offline');
      setIsLoading(false);
    });

    setClient(mqttClient);
  };

  const handleSaveAndConnect = async () => {
    if (!broker || !topic) return alert('Broker and Topic are required.');
    
    if (isSupabaseConfigured) {
      setStatus('Connected'); // Node backend starts subscribing immediately
      
      try {
        await fetch(`${API_URL}/clients/${clientId}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${user?.token || ''}`
          },
          body: JSON.stringify({
            broker_url: broker,
            topic: topic,
            status: 'Connected'
          })
        });
      } catch (err) {
        console.error('Failed to sync save/connect with backend:', err);
      }
    } else {
      localStorage.setItem(brokerKey, broker);
      localStorage.setItem(topicKey, topic);
      connectToBroker(broker, topic);
    }
  };

  const handleDisconnect = async () => {
    if (isSupabaseConfigured) {
      setStatus('Disconnected');
      setSlots({});
      
      try {
        await fetch(`${API_URL}/clients/${clientId}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${user?.token || ''}`
          },
          body: JSON.stringify({
            status: 'Disconnected'
          })
        });
      } catch (err) {
        console.error('Failed to disconnect on backend:', err);
      }
    } else {
      if (client) client.end();
      localStorage.removeItem(statusKey);
      setStatus('Disconnected');
      setClient(null);
      setSlots({});
      localStorage.removeItem(slotsKey);
    }
  };

  const handleAddSlot = async () => {
    const id = newSlotId.trim().toLowerCase();
    if (!id) return alert('Enter slot ID');
    if (slots[id]) return alert('Slot already exists');
    if (!selectedDeviceId) return alert('Please select a hardware sensor to deploy.');
    
    // Optimistic Update
    setSlots(prev => ({
      ...prev,
      [id]: { 
        status: 0, 
        distance: '—', 
        label: 'Empty', 
        lastSeen: 'Never',
        device_id: selectedDeviceId 
      }
    }));
    setNewSlotId('');
    setSelectedDeviceId('');

    if (isSupabaseConfigured) {
      try {
        await fetch(`${API_URL}/slots`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${user?.token || ''}`
          },
          body: JSON.stringify({
            client_id: clientId,
            slot_number: id,
            device_id: selectedDeviceId,
            status: 0,
            distance: '—',
            label: 'Empty'
          })
        });
        fetchUnassignedDevices();
      } catch (err) {
        console.error('Failed to create slot in database:', err);
      }
    }
  };

  const handleRemoveSlot = async (id) => {
    // Optimistic Update
    setSlots(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

    if (isSupabaseConfigured) {
      try {
        // Find UUID of this slot first
        const headers = { 'Authorization': `Bearer ${user?.token || ''}` };
        const slotsRes = await fetch(`${API_URL}/slots?client_id=${clientId}`, { headers });
        if (slotsRes.ok) {
          const slotsData = await slotsRes.json();
          const target = slotsData.find(s => s.slot_number === id);
          if (target) {
            await fetch(`${API_URL}/slots/${target.id}`, {
              method: 'DELETE',
              headers
            });
            setTimeout(fetchUnassignedDevices, 300);
          }
        }
      } catch (err) {
        console.error('Failed to remove slot from database:', err);
      }
    }
  };

  const totalSlots = Object.keys(slots).length;
  const occupiedSlots = Object.values(slots).filter(s => s.status === 1).length;
  const emptySlots = totalSlots - occupiedSlots;

  return (
    <>
      <div style={{ marginBottom: '1.5rem' }}>
        <button className="btn-secondary btn" onClick={() => navigate('/clients')} style={{ padding: '0.5rem 1rem', fontSize: '0.8rem' }}>
          <ArrowLeft size={14} /> Back to Clients
        </button>
      </div>

      <div className="page-header">
        <div>
          <h1 className="page-title">Client: {clientId}</h1>
          <p className="page-subtitle">Live parking monitor and connection settings for this client.</p>
        </div>
        <div className="status-pill">
          <div className={`status-dot ${status === 'Connected' ? 'connected' : status.includes('Error') ? 'error' : ''}`}></div>
          {status}
        </div>
      </div>

      <div className="summary-grid">
        <div className="summary-card">
          <div className="summary-label">Total Slots</div>
          <div className="summary-value val-total">{totalSlots}</div>
        </div>
        <div className="summary-card">
          <div className="summary-label">Available</div>
          <div className="summary-value val-empty">{emptySlots}</div>
        </div>
        <div className="summary-card">
          <div className="summary-label">Occupied</div>
          <div className="summary-value val-occupied">{occupiedSlots}</div>
        </div>
      </div>

      {/* Dynamic Link Generation Panel */}
      <div className="panel" style={{ border: status === 'Connected' ? '1px solid rgba(34, 197, 94, 0.4)' : '1px solid var(--surface-border)', transition: 'all 0.3s ease' }}>
        <div className="panel-title" style={{ color: status === 'Connected' ? '#22c55e' : 'var(--text-secondary)' }}>
          <ExternalLink size={16} /> Client User Dashboard Link
        </div>
        
        {status === 'Connected' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              A live public monitor link has been successfully generated for this client. Users can view parking availability in real-time.
            </p>
            <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <input 
                className="input-field" 
                readOnly
                value={userDashboardUrl} 
                style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: '0.85rem', color: '#22c55e', background: 'rgba(34, 197, 94, 0.05)', borderColor: 'rgba(34, 197, 94, 0.2)', minWidth: '200px' }}
              />
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button className="btn btn-secondary" onClick={handleCopyLink} style={{ display: 'inline-flex', gap: '0.5rem', minWidth: '120px' }}>
                  {copied ? <Check size={16} color="#22c55e" /> : <Copy size={16} />}
                  {copied ? 'Copied!' : 'Copy Link'}
                </button>
                <button className="btn btn-primary" onClick={() => window.open(userDashboardUrl, '_blank')}>
                  <ExternalLink size={16} /> Launch Monitor
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.5rem 0' }}>
            <AlertCircle size={20} color="var(--text-secondary)" style={{ opacity: 0.7 }} />
            <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              User Dashboard link will be generated once you configure the broker and establish a <strong>Connected</strong> state.
            </div>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-title">
          <Settings size={16} /> Slot Management
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Slot ID</th>
              <th>Status</th>
              <th>Provisioned Sensor</th>
              <th>Distance</th>
              <th>Last Seen</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {totalSlots === 0 ? (
              <tr>
                <td colSpan="6">
                  <div className="empty-message">No slots configured. Add one below or wait for a sensor.</div>
                </td>
              </tr>
            ) : (
              Object.entries(slots).map(([id, s]) => (
                <tr key={id}>
                  <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{id.toUpperCase()}</td>
                  <td>
                    <span className={`badge ${s.status === 1 ? 'occupied' : s.status === 0 ? 'empty' : 'waiting'}`}>
                      {s.status === 1 ? <AlertCircle size={12}/> : <Activity size={12}/>}
                      {s.label}
                    </span>
                  </td>
                  <td>
                    {s.device_id ? (
                      <span className="badge empty" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: '#a855f7', background: 'rgba(168, 85, 247, 0.05)', borderColor: 'rgba(168, 85, 247, 0.2)', padding: '0.2rem 0.5rem' }}>
                        {s.device_id}
                      </span>
                    ) : (
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                        None (Legacy)
                      </span>
                    )}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{s.distance && s.distance !== '—' ? `${s.distance} mm` : '—'}</td>
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>{s.lastSeen}</td>
                  <td>
                    <button className="btn-danger-text" onClick={() => handleRemoveSlot(id)} title="Remove Slot">
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="form-row">
        <div className="panel" style={{ flex: 1, marginBottom: 0 }}>
          <div className="panel-title" style={{ color: '#a855f7' }}>
            <Radio size={16} /> Deploy & Provision Sensor
          </div>
          <div className="form-group" style={{ marginBottom: '0.75rem' }}>
            <label>Parking Slot ID</label>
            <input 
              className="input-field" 
              value={newSlotId} 
              onChange={e => setNewSlotId(e.target.value)}
              placeholder="e.g. slot3"
            />
          </div>
          <div className="form-group" style={{ marginBottom: '1.25rem' }}>
            <label>Select Unassigned Hardware Sensor</label>
            <select 
              className="filter-select"
              value={selectedDeviceId}
              onChange={e => setSelectedDeviceId(e.target.value)}
              style={{ width: '100%', borderColor: 'rgba(168, 85, 247, 0.2)' }}
            >
              <option value="">-- Choose registered device --</option>
              {unassignedDevices.length === 0 ? (
                <option disabled value="">No unassigned devices in inventory</option>
              ) : (
                unassignedDevices.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.id})
                  </option>
                ))
              )}
            </select>
            {unassignedDevices.length === 0 && (
              <p style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '0.35rem', lineHeight: '1.3' }}>
                💡 register physical sensors in the <span style={{ color: 'var(--primary-color)', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => navigate('/')}>Global Overview</span> inventory first.
              </p>
            )}
          </div>
          <button className="btn btn-primary" style={{ width: '100%', background: '#a855f7', borderColor: '#a855f7' }} onClick={handleAddSlot}>
            <Plus size={16} /> Deploy Sensor to Slot
          </button>
        </div>

        <div className="panel" style={{ flex: 2, marginBottom: 0 }}>
          <div className="panel-title">
            <Radio size={16} /> Live Monitor Control
          </div>
          <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '1.5rem', lineHeight: '1.5' }}>
            The parking monitor establishes a real-time connection to the global telemetry broker. You can force-disconnect this client's public dashboard if maintenance is required.
          </p>
          <div className="form-row" style={{ marginBottom: 0 }}>
            <button className="btn btn-primary" style={{ flex: 2 }} onClick={handleSaveAndConnect} disabled={isLoading || status === 'Connected'}>
              {isLoading ? 'Connecting...' : status === 'Connected' ? 'Live Connection Active' : 'Activate Live Monitor'}
            </button>
            <button className="btn btn-secondary" style={{ color: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.2)' }} onClick={handleDisconnect} disabled={status === 'Disconnected'}>
              Disconnect Monitor
            </button>
          </div>
        </div>
      </div>

      <div className="panel" style={{ marginTop: '1.5rem' }}>
        <div className="panel-title">
          <Activity size={16} /> Event Log
        </div>
        <ul className="log-list">
          {logs.length === 0 ? (
            <div className="empty-message">No events yet</div>
          ) : (
            logs.map((log) => (
              <li key={log.id} className="log-item">
                <span className="l-slot">{log.slotId}</span>
                <span className={`l-event ${log.isOcc ? 'occ' : 'emp'}`}>{log.label}</span>
                <span className="l-dist">{log.dist !== '—' ? `${log.dist} mm` : '—'}</span>
                <span className="l-time">{log.time}</span>
              </li>
            ))
          )}
        </ul>
      </div>
    </>
  );
}
