import React, { useState, useEffect } from 'react';
import mqtt from 'mqtt';
import { CarFront, Radio } from 'lucide-react';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import carParkedImg from './assets/car_parked.png';

export default function App() {
  const [status, setStatus] = useState('Disconnected');
  const [client, setClient] = useState(null);
  const [slots, setSlots] = useState({});
  const [clientName, setClientName] = useState('');
  
  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

  // Extract token or fallback client ID from URL
  const urlParams = new URLSearchParams(window.location.search);
  const token = urlParams.get('token');
  const fallbackClientId = urlParams.get('clientId') || 'C-1001';
  
  const [clientId, setClientId] = useState(token ? null : fallbackClientId);
  const [isInitializing, setIsInitializing] = useState(token ? true : false);

  // Resolve token and load client metadata
  useEffect(() => {
    const fetchClientMeta = async () => {
      if (token) {
        try {
          const baseUrl = API_URL.replace(/\/api$/, '');
          const res = await fetch(`${baseUrl}/public/client/${token}`);
          if (res.ok) {
            const data = await res.json();
            setClientId(data.id);
            setClientName(data.name);
          } else {
            setStatus('Invalid Link');
          }
        } catch (err) {
          setStatus('Connection Error');
        } finally {
          setIsInitializing(false);
        }
      } else if (clientId) {
        // Fallback backward compatibility for ?clientId=
        try {
          if (isSupabaseConfigured) {
            const { data, error } = await supabase
              .from('clients')
              .select('*')
              .eq('id', clientId)
              .single();
              
            if (!error && data) {
              setClientName(data.name);
            } else {
              setClientName(clientId);
            }
          } else {
            const clientsData = localStorage.getItem('parq_clients');
            if (clientsData) {
              const clientList = JSON.parse(clientsData);
              const match = clientList.find(c => c.id === clientId);
              setClientName(match ? match.name : clientId);
            } else {
              setClientName(clientId);
            }
          }
        } catch (err) {
          setClientName(clientId);
        }
      }
    };

    fetchClientMeta();
  }, [token, clientId, API_URL]);

  const nowTime = () => {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const slotIdFromTopic = (t) => {
    const parts = t.split('/');
    return parts.length >= 2 ? parts[parts.length - 2] : t;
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

    const label = data.label || (data.status === 1 ? 'Occupied' : 'Empty');
    const dist = data.distance !== undefined ? data.distance : '—';

    setSlots(prev => ({
      ...prev,
      [slotId]: { status: data.status, distance: dist, label, lastSeen: nowTime() }
    }));
  };

  const connectToBroker = () => {
    if (client) return;

    // Load client-specific broker connection details
    const brokerUrl = localStorage.getItem(`parq_broker_${clientId}`);
    const topic = localStorage.getItem(`parq_topic_${clientId}`);
    const adminStatus = localStorage.getItem(`parq_broker_status_${clientId}`);

    if (adminStatus !== 'connected') {
      setStatus('Disabled by Admin');
      return;
    }

    if (!brokerUrl || !topic) {
      setStatus('Not Configured');
      return;
    }

    setStatus('Connecting...');

    const mqttClientId = `parq_user_${clientId}_${Math.random().toString(16).slice(2, 8)}`;
    const mqttClient = mqtt.connect(brokerUrl, { clientId: mqttClientId, clean: true, reconnectPeriod: 3000 });

    mqttClient.on('connect', () => {
      setStatus('Live');
      mqttClient.subscribe(topic);
    });

    mqttClient.on('message', handleMessage);
    
    mqttClient.on('error', (err) => {
      setStatus(`Error: ${err.message}`);
    });
    
    mqttClient.on('reconnect', () => setStatus('Reconnecting...'));
    mqttClient.on('offline', () => setStatus('Offline'));

    setClient(mqttClient);
  };

  // Sync state from Supabase or localStorage on load
  useEffect(() => {
    if (!clientId) return; // Wait until token is resolved

    if (isSupabaseConfigured) {
      // 1. Fetch initial client status and slots from database
      const initializeDashboard = async () => {
        try {
          // Fetch client status
          const { data: clientData, error: clientError } = await supabase
            .from('clients')
            .select('status, name')
            .eq('id', clientId)
            .single();

          if (!clientError && clientData) {
            setClientName(clientData.name);
            if (clientData.status === 'Disconnected') {
              setStatus('Disabled by Admin');
            } else {
              setStatus('Live');
            }
          } else {
            setStatus('Live');
          }

          // Fetch slots
          const { data: slotsData, error: slotsError } = await supabase
            .from('slots')
            .select('*')
            .eq('client_id', clientId);
            
          if (!slotsError && slotsData) {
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
                lastSeen: timeStr
              };
            });
            setSlots(slotsMap);
          }
        } catch (err) {
          console.error('Failed to initialize user dashboard from database:', err);
        }
      };

      initializeDashboard();

      // 2. Setup Supabase Realtime channel for slots
      const slotsChannel = supabase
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
              // Supabase sends only primary key `id` in payload.old for DELETE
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
                lastSeen: timeStr
              }
            }));
          }
        })
        .subscribe();

      // 3. Setup Supabase Realtime channel for client status changes
      const clientsChannel = supabase
        .channel(`public:clients:id=eq.${clientId}`)
        .on('postgres_changes', {
          event: 'UPDATE',
          schema: 'public',
          table: 'clients',
          filter: `id=eq.${clientId}`
        }, payload => {
          if (payload.new && payload.new.status === 'Disconnected') {
            setStatus('Disabled by Admin');
          } else {
            setStatus('Live');
          }
        })
        .subscribe();

      return () => {
        supabase.removeChannel(slotsChannel);
        supabase.removeChannel(clientsChannel);
      };
    } else {
      // Local Storage Fallback Mode
      const loadSlots = () => {
        const stored = localStorage.getItem(`parq_slots_${clientId}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          const filtered = Object.fromEntries(
            Object.entries(parsed).filter(([_, s]) => s.status !== -1)
          );
          setSlots(filtered);
        } else {
          setSlots({});
        }
      };

      loadSlots();
      connectToBroker();

      const handleStorage = (e) => {
        if (e.key === `parq_broker_status_${clientId}`) {
          if (e.newValue !== 'connected') {
            if (client) client.end();
            setClient(null);
            setStatus('Disabled by Admin');
            setSlots({});
          } else {
            connectToBroker();
          }
        }
        
        if (e.key === `parq_slots_${clientId}`) {
          const newSlots = JSON.parse(e.newValue || '{}');
          const filtered = Object.fromEntries(
            Object.entries(newSlots).filter(([_, s]) => s.status !== -1)
          );
          setSlots(filtered);
        }
      };

      window.addEventListener('storage', handleStorage);
      return () => {
        window.removeEventListener('storage', handleStorage);
        if (client) {
          client.end();
        }
      };
    }
    // eslint-disable-next-line
  }, [client, clientId]);

  const totalSlots = Object.keys(slots).length;
  const occupiedSlots = Object.values(slots).filter(s => s.status === 1).length;
  const emptySlots = totalSlots - occupiedSlots;

  return (
    <div className="app-container">
      {/* Topbar */}
      <div className="topbar">
        <div className="brand">
          <img src="/logo.png" alt="ParQ Logo" className="brand-logo" />
          ParQ <span>Monitor</span>
          {clientName && (
            <span style={{ 
              fontSize: '0.85rem', 
              color: 'var(--text-secondary)', 
              marginLeft: '0.75rem', 
              borderLeft: '1px solid var(--surface-border)', 
              paddingLeft: '0.75rem',
              fontWeight: 500
            }}>
              {clientName}
            </span>
          )}
        </div>
        <div className="status-pill">
          <div className={`status-dot ${status === 'Live' ? 'connected' : status.includes('Error') || status.includes('Disabled') || status.includes('Not Configured') ? 'error' : ''}`}></div>
          {status}
        </div>
      </div>

      {/* Summary */}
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

      {/* Grid Display */}
      {status === 'Not Configured' ? (
        <div className="empty-state" style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--surface-color)', border: '1px solid var(--surface-border)', borderRadius: '16px' }}>
          <Radio size={48} style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', opacity: 0.6 }} />
          <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Monitor Not Configured</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', maxWidth: '450px', margin: '0 auto' }}>
            The parking monitor for client <strong>{clientId}</strong> is standing by. Set up the broker URL and connection details in the Admin Dashboard to activate this view.
          </p>
        </div>
      ) : status === 'Disabled by Admin' ? (
        <div className="empty-state" style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--surface-color)', border: '1px solid var(--surface-border)', borderRadius: '16px' }}>
          <Radio size={48} style={{ color: 'var(--occupied-text)', marginBottom: '1.5rem', opacity: 0.6 }} />
          <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Connection Disconnected</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', maxWidth: '450px', margin: '0 auto' }}>
            This live monitor has been disconnected by the system administrator. Connect in the Admin Dashboard to restart the feed.
          </p>
        </div>
      ) : isInitializing ? (
        <div className="empty-state" style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--surface-color)', border: '1px solid var(--surface-border)', borderRadius: '16px' }}>
          <Radio size={48} style={{ color: 'var(--primary-color)', marginBottom: '1.5rem', opacity: 0.8, animation: 'pulse 2s infinite' }} />
          <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Authenticating Secure Link...</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', maxWidth: '450px', margin: '0 auto' }}>
            Please wait while we establish a secure connection to your dashboard.
          </p>
        </div>
      ) : totalSlots === 0 ? (
        <div className="empty-state" style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--surface-color)', border: '1px solid var(--surface-border)', borderRadius: '16px' }}>
          <Radio size={48} style={{ color: 'var(--primary-color)', marginBottom: '1.5rem', opacity: 0.8, animation: 'pulse 2s infinite' }} />
          <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem' }}>Awaiting Sensors...</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', maxWidth: '450px', margin: '0 auto' }}>
            Connection established successfully. Standing by for incoming slot data. Please verify slots are defined in the Admin panel.
          </p>
        </div>
      ) : (
        <div className="slot-grid">
          {Object.entries(slots).map(([id, s]) => (
            <div key={id} className={`slot-card ${s.status === 1 ? 'occupied' : 'empty'}`}>
              <div className="slot-head">
                <span className="slot-name">{id.toUpperCase()}</span>
                <span className="slot-badge">{s.label}</span>
              </div>
              <div className="slot-body">
                {s.status === 1 ? (
                  <img src={carParkedImg} className="slot-icon" alt="Occupied" style={{ height: '72px', width: 'auto', objectFit: 'contain' }} />
                ) : (
                  <CarFront size={64} className="slot-icon" strokeWidth={1.5} />
                )}
                <div className="slot-label">{s.label}</div>
                <div className="slot-dist">{s.distance && s.distance !== '—' ? `${s.distance} mm` : '—'}</div>
                <div className="slot-time">updated {s.lastSeen}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
