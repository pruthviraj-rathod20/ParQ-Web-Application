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
  const { user } = useAuth();
  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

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
    const fetchBackendData = async () => {
      try {
        const headers = { 'Authorization': `Bearer ${user?.token || ''}` };
        const clientsRes = await fetch(`${API_URL}/clients`, { headers });
        if (clientsRes.ok) {
          const clientsData = await clientsRes.json();
          setClients(clientsData);
          if (!isSupabaseConfigured) {
            localStorage.setItem('parq_clients', JSON.stringify(clientsData));
          }
        }

        const devicesRes = await fetch(`${API_URL}/devices`, { headers });
        if (devicesRes.ok) {
          const devicesData = await devicesRes.json();
          // Map database client_id to frontend clientId
          const mappedDevices = devicesData.map(d => ({
            ...d,
            clientId: d.client_id || d.clientId
          }));
          setDevices(mappedDevices);
          if (!isSupabaseConfigured) {
            localStorage.setItem('parq_devices', JSON.stringify(mappedDevices));
          }
        }
      } catch (err) {
        console.warn('Backend API connection failed, using local fallback:', err);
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
  }, [user?.token]);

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
      { title: 'Total Clients', value: totalClientsCount, desc: 'Registered Organizations', icon: Users, color: 'var(--primary-color)' },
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
      await fetch(`${API_URL}/devices/${deviceId}`, {
        method: 'PUT',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${user?.token || ''}`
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
        await fetch(`${API_URL}/devices/${deviceId}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${user?.token || ''}` }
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
        await fetch(`${API_URL}/devices`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${user?.token || ''}`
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
        await fetch(`${API_URL}/devices/${editingDevice.id}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${user?.token || ''}`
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
                        className="btn btn-secondary"
                        onClick={() => handleOpenEditModal(device)}
                        title="Edit Device"
                      >
                        <Settings size={16} />
                      </button>
                      <button 
                        className="btn btn-secondary"
                        style={{ color: 'var(--occupied-text, #ef4444)', borderColor: 'rgba(239, 68, 68, 0.2)' }}
                        onClick={() => handleDeleteDevice(device.id)}
                        title="Delete Device"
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
                {editingDevice ? `Edit Device: ${editingDevice.id}` : 'Add New Hardware Device'}
              </h3>
              <button className="modal-close" onClick={() => setIsModalOpen(false)}>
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
                <label>Device ID</label>
                <input 
                  type="text"
                  className="input-field"
                  placeholder="e.g. DEV-1009"
                  value={formId}
                  onChange={e => setFormId(e.target.value)}
                  style={{ textTransform: 'uppercase' }}
                />
              </div>

              <div className="form-group">
                <label>Device Friendly Name</label>
                <input 
                  type="text"
                  className="input-field"
                  placeholder="e.g. South Lot Camera 3"
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>Device Type</label>
                <select 
                  className="filter-select"
                  value={formType}
                  onChange={e => setFormType(e.target.value)}
                  style={{ width: '100%' }}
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
                  className="filter-select"
                  value={formStatus}
                  onChange={e => setFormStatus(e.target.value)}
                  style={{ width: '100%' }}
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
