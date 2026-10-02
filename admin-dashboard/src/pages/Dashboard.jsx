import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { 
  Users, 
  Cpu, 
  Activity, 
  AlertCircle, 
  Search, 
  Plus, 
  Edit2, 
  Trash2, 
  X, 
  ArrowUpRight,
  Settings
} from 'lucide-react';

export default function Dashboard() {
  const { user, getToken, logout } = useAuth();
  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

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

  // Error state for API communication
  const [apiError, setApiError] = useState(null);

  // Initialize state from local storage only if Supabase is not configured
  const [clients, setClients] = useState(() => {
    if (isSupabaseConfigured) return [];
    const saved = localStorage.getItem('parq_clients');
    return saved ? JSON.parse(saved) : [];
  });

  const [devices, setDevices] = useState(() => {
    if (isSupabaseConfigured) return [];
    const saved = localStorage.getItem('parq_devices');
    return saved ? JSON.parse(saved) : [];
  });

  // Fetch from Express Backend on load and setup Realtime Subscriptions
  useEffect(() => {
    let isMounted = true;

    const fetchBackendData = async () => {
      try {
        const authHeader = await getAuthHeader();
        console.log('[Admin Dashboard] Fetching data from backend. Token present:', !!authHeader.Authorization);

        const [clientsRes, devicesRes] = await Promise.all([
          fetch(`${API_URL}/clients`, { headers: authHeader }),
          fetch(`${API_URL}/devices`, { headers: authHeader })
        ]);

        if (!isMounted) return;

        if (clientsRes.status === 401 || devicesRes.status === 401) {
          setApiError({
            type: 'auth',
            message: 'Session expired or unauthorized token. Please sign in again.'
          });
          return;
        }

        if (clientsRes.status === 403 || devicesRes.status === 403) {
          setApiError({
            type: 'auth',
            message: 'Access forbidden: Administrator privileges required.'
          });
          return;
        }

        if (clientsRes.ok) {
          const clientsData = await clientsRes.json();
          console.log('[Admin Dashboard] Loaded clients from backend:', clientsData.length);
          setClients(clientsData);
          if (!isSupabaseConfigured) {
            localStorage.setItem('parq_clients', JSON.stringify(clientsData));
          }
        } else {
          console.error('[Admin Dashboard] API error fetching clients:', clientsRes.status, clientsRes.statusText);
          setApiError({
            type: 'server',
            message: `Failed to load clients data from backend (HTTP ${clientsRes.status}).`
          });
        }

        if (devicesRes.ok) {
          const devicesData = await devicesRes.json();
          console.log('[Admin Dashboard] Loaded devices from backend:', devicesData.length);
          // Map database client_id to frontend clientId
          const mappedDevices = devicesData.map(d => ({
            ...d,
            clientId: d.client_id || d.clientId,
            lastPing: d.last_ping ? new Date(d.last_ping).toLocaleTimeString() : (d.lastPing || 'Never')
          }));
          setDevices(mappedDevices);
          if (!isSupabaseConfigured) {
            localStorage.setItem('parq_devices', JSON.stringify(mappedDevices));
          }
        } else {
          console.error('[Admin Dashboard] API error fetching devices:', devicesRes.status, devicesRes.statusText);
          setApiError({
            type: 'server',
            message: `Failed to load devices data from backend (HTTP ${devicesRes.status}).`
          });
        }

        if (clientsRes.ok && devicesRes.ok) {
          setApiError(null);
        }
      } catch (err) {
        console.error('[Admin Dashboard] API connection failed:', err);
        if (isMounted) {
          setApiError({
            type: 'connection',
            message: `Cannot connect to backend server at ${API_URL}. Is the server running?`
          });
        }
      }
    };
    fetchBackendData();

    // Supabase Realtime subscriptions for live device and client updates
    if (isSupabaseConfigured && supabase) {
      const devicesChannel = supabase
        .channel('dashboard:devices')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'devices' }, payload => {
          if (payload.eventType === 'DELETE') {
            setDevices(prev => prev.filter(d => d.id !== payload.old.id));
          } else if (payload.eventType === 'INSERT') {
            const mapped = {
              ...payload.new,
              clientId: payload.new.client_id || payload.new.clientId
            };
            setDevices(prev => [mapped, ...prev.filter(d => d.id !== mapped.id)]);
          } else if (payload.eventType === 'UPDATE') {
            setDevices(prev => prev.map(d => {
              if (d.id === payload.new.id) {
                return {
                  ...d,
                  ...payload.new,
                  clientId: payload.new.client_id || payload.new.clientId
                };
              }
              return d;
            }));
          }
        })
        .subscribe();

      const clientsChannel = supabase
        .channel('dashboard:clients')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, payload => {
          if (payload.eventType === 'DELETE') {
            setClients(prev => prev.filter(c => c.id !== payload.old.id));
          } else if (payload.eventType === 'INSERT') {
            setClients(prev => [payload.new, ...prev.filter(c => c.id !== payload.new.id)]);
          } else if (payload.eventType === 'UPDATE') {
            setClients(prev => prev.map(c => c.id === payload.new.id ? { ...c, ...payload.new } : c));
          }
        })
        .subscribe();

      return () => {
        supabase.removeChannel(devicesChannel);
        supabase.removeChannel(clientsChannel);
      };
    }
  }, [user?.token, user?.id]);

  // Filtering states
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedClientFilter, setSelectedClientFilter] = useState('All');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('All');

  // Modal / Form states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState(null);
  
  const [formId, setFormId] = useState('');
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState('Ultrasonic Slot Sensor');
  const [formClientId, setFormClientId] = useState('');
  const [formStatus, setFormStatus] = useState('Active');
  
  const [validationError, setValidationError] = useState('');

  // 1. Calculate high-level KPIs dynamically
  const kpis = useMemo(() => {
    const totalClientsCount = clients.length;
    const totalDevicesCount = devices.length;
    const activeDevicesCount = devices.filter(d => d.status === 'Active').length;
    const inactiveDevicesCount = totalDevicesCount - activeDevicesCount;

    return [
      { title: 'Total Clients', value: totalClientsCount, desc: 'Registered Organizations', icon: Users, color: '#3b82f6' },
      { title: 'Total Devices', value: totalDevicesCount, desc: 'Monitored hardware nodes', icon: Cpu, color: '#a855f7' },
      { title: 'Active Devices', value: activeDevicesCount, desc: 'Broadcasting live MQTT pings', icon: Activity, color: '#22c55e' },
      { title: 'Inactive Devices', value: inactiveDevicesCount, desc: 'Offline or disconnected', icon: AlertCircle, color: '#ef4444' },
    ];
  }, [clients, devices]);

  // Filter devices list based on search term & select filters
  const filteredDevices = useMemo(() => {
    return devices.filter(device => {
      const matchesSearch = 
        device.id.toLowerCase().includes(searchTerm.toLowerCase()) || 
        device.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        device.type.toLowerCase().includes(searchTerm.toLowerCase());
      
      const matchesClient = selectedClientFilter === 'All' 
        || (selectedClientFilter === 'Unassigned' && (!device.clientId && !device.client_id))
        || device.clientId === selectedClientFilter 
        || device.client_id === selectedClientFilter;
      const matchesStatus = selectedStatusFilter === 'All' || device.status === selectedStatusFilter;

      return matchesSearch && matchesClient && matchesStatus;
    });
  }, [devices, searchTerm, selectedClientFilter, selectedStatusFilter]);

  // Quick toggle status switch handler
  const handleToggleStatus = async (deviceId) => {
    const targetDev = devices.find(d => d.id === deviceId);
    if (!targetDev) return;

    const nextStatus = targetDev.status === 'Active' ? 'Inactive' : 'Active';
    
    // Optimistic Update
    setDevices(prev => prev.map(d => {
      if (d.id === deviceId) {
        return { 
          ...d, 
          status: nextStatus,
          lastPing: nextStatus === 'Active' ? 'Just now' : d.lastPing 
        };
      }
      return d;
    }));

    try {
      const authHeader = await getAuthHeader();
      await fetch(`${API_URL}/devices/${deviceId}`, {
        method: 'PUT',
        headers: { 
          'Content-Type': 'application/json',
          ...authHeader
        },
        body: JSON.stringify({ status: nextStatus })
      });
    } catch (err) {
      console.error('Failed to sync device status switch with backend:', err);
    }
  };

  // Delete device handler
  const handleDeleteDevice = async (deviceId) => {
    if (window.confirm(`Are you sure you want to delete device ${deviceId}?`)) {
      // Optimistic Update
      setDevices(prev => prev.filter(d => d.id !== deviceId));

      try {
        const authHeader = await getAuthHeader();
        await fetch(`${API_URL}/devices/${deviceId}`, {
          method: 'DELETE',
          headers: authHeader
        });
      } catch (err) {
        console.error('Failed to delete device from backend:', err);
      }
    }
  };

  // Open modal for adding device
  const handleOpenAddModal = () => {
    setEditingDevice(null);
    setFormId('');
    setFormName('');
    setFormType('Ultrasonic Slot Sensor');
    setFormClientId(''); // Unassigned by default
    setFormStatus('Active');
    setValidationError('');
    setIsModalOpen(true);
  };

  // Open modal for editing device
  const handleOpenEditModal = (device) => {
    setEditingDevice(device);
    setFormId(device.id);
    setFormName(device.name);
    setFormType(device.type);
    setFormClientId(device.clientId || device.client_id);
    setFormStatus(device.status);
    setValidationError('');
    setIsModalOpen(true);
  };

  // Save device from modal submission
  const handleSaveDevice = async (e) => {
    e.preventDefault();
    setValidationError('');

    const trimmedId = formId.trim().toUpperCase();
    const trimmedName = formName.trim();

    if (!trimmedId || !trimmedName) {
      setValidationError('Device ID and Name are required.');
      return;
    }

    const payload = {
      id: trimmedId,
      name: trimmedName,
      type: formType,
      client_id: formClientId || null,
      status: formStatus
    };

    if (!editingDevice) {
      // Check duplicate ID for new devices
      const isDuplicate = devices.some(d => d.id === trimmedId);
      if (isDuplicate) {
        setValidationError(`Device with ID ${trimmedId} already exists.`);
        return;
      }

      // Add device Optimistic Update
      const newDevice = {
        id: trimmedId,
        name: trimmedName,
        type: formType,
        clientId: formClientId || null,
        client_id: formClientId || null,
        status: formStatus,
        lastPing: formStatus === 'Active' ? 'Just now' : 'Never'
      };
      setDevices(prev => [...prev, newDevice]);

      try {
        const authHeader = await getAuthHeader();
        await fetch(`${API_URL}/devices`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            ...authHeader
          },
          body: JSON.stringify(payload)
        });
      } catch (err) {
        console.error('Failed to create device in backend:', err);
      }
    } else {
      // Edit device Optimistic Update
      setDevices(prev => prev.map(d => {
        if (d.id === editingDevice.id) {
          return {
            ...d,
            name: trimmedName,
            type: formType,
            clientId: formClientId || null,
            client_id: formClientId || null,
            status: formStatus,
            lastPing: formStatus === 'Active' && d.status === 'Inactive' ? 'Just now' : d.lastPing
          };
        }
        return d;
      }));

      try {
        const authHeader = await getAuthHeader();
        await fetch(`${API_URL}/devices/${editingDevice.id}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            ...authHeader
          },
          body: JSON.stringify(payload)
        });
      } catch (err) {
        console.error('Failed to update device in backend:', err);
      }
    }

    setIsModalOpen(false);
  };

  // Client ID map to name
  const clientNameMap = useMemo(() => {
    const map = {};
    clients.forEach(c => {
      map[c.id] = c.name;
    });
    return map;
  }, [clients]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Global Overview</h1>
          <p className="page-subtitle">Unified administration dashboard for all clients and parking devices.</p>
        </div>
      </div>

      {/* Visual Error Banner if backend or session failure occurs */}
      {apiError && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: apiError.type === 'auth' ? 'rgba(239, 68, 68, 0.15)' : 'rgba(245, 158, 11, 0.15)',
          border: `1px solid ${apiError.type === 'auth' ? '#ef4444' : '#f59e0b'}`,
          borderRadius: '8px',
          padding: '1rem 1.25rem',
          marginBottom: '1.5rem',
          color: '#f8fafc'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <AlertCircle color={apiError.type === 'auth' ? '#ef4444' : '#f59e0b'} size={22} />
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>
                {apiError.type === 'auth' ? 'Authentication Notice' : 'Data Sync Warning'}
              </div>
              <div style={{ fontSize: '0.85rem', color: '#cbd5e1' }}>{apiError.message}</div>
            </div>
          </div>
          {apiError.type === 'auth' ? (
            <button 
              onClick={() => logout && logout()} 
              className="btn btn-primary"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.8rem', whiteSpace: 'nowrap' }}
            >
              Sign In Again
            </button>
          ) : (
            <button 
              onClick={() => window.location.reload()} 
              className="btn"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.8rem', whiteSpace: 'nowrap', backgroundColor: 'rgba(255,255,255,0.1)' }}
            >
              Reload Page
            </button>
          )}
        </div>
      )}

      {/* Dynamic KPI Cards */}
      <div className="analytics-grid">
        {kpis.map((kpi, i) => {
          const Icon = kpi.icon;
          return (
            <div className="panel stat-card" key={i}>
              <div className="stat-header">
                <div className="stat-icon-wrapper" style={{ backgroundColor: `${kpi.color}20`, color: kpi.color }}>
                  <Icon size={20} />
                </div>
                <span className="stat-change"><ArrowUpRight size={14} /></span>
              </div>
              <div className="stat-value">{kpi.value}</div>
              <div className="stat-title">{kpi.title}</div>
              <div className="stat-desc">{kpi.desc}</div>
            </div>
          );
        })}
      </div>

      {/* Device Management Dashboard Section */}
      <div className="panel">
        <div className="panel-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', flexWrap: 'wrap', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Cpu size={16} /> Device Management Dashboard
          </div>
          <button className="btn btn-primary" onClick={handleOpenAddModal} style={{ padding: '0.4rem 0.8rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
            <Plus size={14} /> Register New Device
          </button>
        </div>

        {/* Search & Filter Row */}
        <div className="filter-bar">
          <div className="search-wrapper">
            <Search size={16} />
            <input 
              type="text" 
              className="input-field" 
              placeholder="Search by Device ID, Name or Model..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
            />
          </div>

          <select 
            className="filter-select"
            value={selectedClientFilter}
            onChange={e => setSelectedClientFilter(e.target.value)}
          >
            <option value="All">All Clients</option>
            <option value="Unassigned">Unassigned Only</option>
            {clients.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>

          <select 
            className="filter-select"
            value={selectedStatusFilter}
            onChange={e => setSelectedStatusFilter(e.target.value)}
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
              <th>Name & Type</th>
              <th>Assigned Client</th>
              <th>Status</th>
              <th>Active Switch</th>
              <th>Last Ping</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredDevices.length === 0 ? (
              <tr>
                <td colSpan="7">
                  <div className="empty-message">No devices found matching your criteria.</div>
                </td>
              </tr>
            ) : (
              filteredDevices.map((device) => (
                <tr key={device.id}>
                  {/* Device ID */}
                  <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    {device.id}
                  </td>
                  
                  {/* Device Details */}
                  <td>
                    <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{device.name}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{device.type}</div>
                  </td>

                  {/* Assigned Client */}
                  <td style={{ fontWeight: 500 }}>
                    {clientNameMap[device.clientId] || clientNameMap[device.client_id] ? (
                      <span style={{ color: 'var(--primary-color)' }}>
                        {clientNameMap[device.clientId] || clientNameMap[device.client_id]}
                      </span>
                    ) : (
                      <span className="badge waiting" style={{ textTransform: 'uppercase', fontSize: '0.7rem', padding: '0.2rem 0.5rem' }}>
                        Unassigned
                      </span>
                    )}
                  </td>

                  {/* Status Badge */}
                  <td>
                    <span className={`badge ${device.status === 'Active' ? 'empty' : 'waiting'}`}>
                      {device.status}
                    </span>
                  </td>

                  {/* Active Toggle Switch */}
                  <td>
                    <label className="switch">
                      <input 
                        type="checkbox" 
                        checked={device.status === 'Active'}
                        onChange={() => handleToggleStatus(device.id)}
                      />
                      <span className="slider"></span>
                    </label>
                  </td>

                  {/* Last Ping */}
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                    {device.lastPing}
                  </td>

                  {/* Action Buttons */}
                  <td>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button 
                        className="btn-icon"
                        onClick={() => handleOpenEditModal(device)}
                        title="Edit Device"
                        aria-label="Edit Device"
                      >
                        <Settings size={16} />
                      </button>
                      <button 
                        className="btn-icon"
                        style={{ color: 'var(--occupied-text, #ef4444)', borderColor: 'rgba(239, 68, 68, 0.2)' }}
                        onClick={() => handleDeleteDevice(device.id)}
                        title="Delete Device"
                        aria-label="Delete Device"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Device Modal */}
      {isModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Cpu size={18} style={{ color: 'var(--primary-accent)' }} />
                {editingDevice ? `Edit Device: ${editingDevice.id}` : 'Add New Hardware Device'}
              </h3>
              <button className="modal-close" onClick={() => setIsModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveDevice} className="auth-form">
              {validationError && (
                <div className="auth-error">
                  <AlertCircle size={16} style={{ marginRight: '0.5rem' }} />
                  {validationError}
                </div>
              )}

              <div className="form-group">
                <label>Device ID <span className="req">*</span></label>
                <input 
                  type="text"
                  className="input-field"
                  placeholder="e.g. DEV-1009"
                  value={formId}
                  onChange={e => setFormId(e.target.value)}
                  style={{ textTransform: 'uppercase' }}
                  required
                />
              </div>

              <div className="form-group">
                <label>Device Friendly Name <span className="req">*</span></label>
                <input 
                  type="text"
                  className="input-field"
                  placeholder="e.g. South Lot Camera 3"
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Device Type</label>
                <select 
                  className="input-field"
                  value={formType}
                  onChange={e => setFormType(e.target.value)}
                >
                  <option value="Ultrasonic Slot Sensor">Ultrasonic Slot Sensor</option>
                  <option value="HD Camera Slot Monitor">HD Camera Slot Monitor</option>
                  <option value="LiDAR Parking Gate Sensor">LiDAR Parking Gate Sensor</option>
                  <option value="Loop Detector Gate Sensor">Loop Detector Gate Sensor</option>
                </select>
              </div>

              {/* Assign to client removed as per request */}

              <div className="form-group">
                <label>Initial Status</label>
                <select 
                  className="input-field"
                  value={formStatus}
                  onChange={e => setFormStatus(e.target.value)}
                >
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>

              <div className="modal-footer">
                <button 
                  type="button" 
                  className="btn btn-secondary" 
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  {editingDevice ? 'Save Changes' : 'Register Device'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
