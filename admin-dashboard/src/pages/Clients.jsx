import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { 
  Users, 
  Edit2, 
  Trash2, 
  ExternalLink, 
  X, 
  AlertCircle,
  Copy,
  Check,
  Key,
  Eye,
  EyeOff,
  ShieldCheck,
  RefreshCw,
  Power,
  Settings
} from 'lucide-react';

export default function Clients() {
  const navigate = useNavigate();
  const { user, getToken } = useAuth();

  const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';
  const userDashboardBase = import.meta.env.VITE_USER_DASHBOARD_URL 
    ? import.meta.env.VITE_USER_DASHBOARD_URL.replace(/\/$/, '')
    : `${window.location.protocol}//${window.location.hostname}:5174`;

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

  // Clients list state
  const [clients, setClients] = useState(() => {
    if (isSupabaseConfigured) return [];
    const saved = localStorage.getItem('parq_clients');
    return saved ? JSON.parse(saved) : [];
  });

  const [isLoading, setIsLoading] = useState(false);

  // Fetch clients from backend
  const fetchClients = async () => {
    setIsLoading(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients`, { headers });
      if (res.ok) {
        const data = await res.json();
        setClients(data);
        if (!isSupabaseConfigured) {
          localStorage.setItem('parq_clients', JSON.stringify(data));
        }
      } else {
        console.error('[Admin Clients] API error fetching clients:', res.status, res.statusText);
      }
    } catch (err) {
      console.error('[Admin Clients] API connection failed:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchClients();

    if (isSupabaseConfigured && supabase) {
      const channel = supabase
        .channel('clients_page:clients')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, payload => {
          fetchClients();
        })
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }
  }, [user?.token, user?.id]);

  // Modal / Form States
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState(null);
  
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formPhone, setFormPhone] = useState('');
  const [formLocation, setFormLocation] = useState('');
  const [formStatus, setFormStatus] = useState('Connected');
  
  const [validationError, setValidationError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Success Modal State (Requirements #2 and #9)
  const [successModalData, setSuccessModalData] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedCredentials, setCopiedCredentials] = useState(false);
  const [showSuccessPassword, setShowSuccessPassword] = useState(false);

  // Password Regeneration Modal State (Requirement #19)
  const [resetModalClient, setResetModalClient] = useState(null);
  const [resetSuccessData, setResetSuccessData] = useState(null);
  const [isResetting, setIsResetting] = useState(false);
  const [copiedResetCreds, setCopiedResetCreds] = useState(false);

  // Clipboard copy tracker for table rows
  const [copiedRowKey, setCopiedRowKey] = useState(null);

  // Helper to generate a strong random password
  const generateStrongPassword = () => {
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%';
    let pwd = 'Pq@';
    for (let i = 0; i < 7; i++) {
      pwd += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return pwd;
  };

  // Open add client modal
  const handleOpenAddModal = () => {
    setEditingClient(null);
    setFormName('');
    setFormEmail('');
    setFormPassword(generateStrongPassword());
    setShowPassword(true);
    setFormPhone('');
    setFormLocation('');
    setFormStatus('Connected');
    setValidationError('');
    setIsModalOpen(true);
  };

  // Open edit client modal
  const handleOpenEditModal = (client) => {
    setEditingClient(client);
    setFormName(client.name || '');
    setFormEmail(client.email || '');
    setFormPassword('');
    setFormPhone(client.phone || '');
    setFormLocation(client.location || '');
    setFormStatus(client.status || 'Connected');
    setValidationError('');
    setIsModalOpen(true);
  };

  // Delete client handler
  const handleDeleteClient = async (clientId, clientName) => {
    if (window.confirm(`Are you sure you want to delete client "${clientName || clientId}"? This will remove all their configurations and credentials.`)) {
      setClients(prev => prev.filter(c => c.id !== clientId));
      
      try {
        const authHeader = await getAuthHeader();
        await fetch(`${API_URL}/clients/${clientId}`, {
          method: 'DELETE',
          headers: authHeader
        });
      } catch (err) {
        console.error('Failed to delete client from backend:', err);
      }

      localStorage.removeItem(`parq_broker_${clientId}`);
      localStorage.removeItem(`parq_topic_${clientId}`);
      localStorage.removeItem(`parq_broker_status_${clientId}`);
      localStorage.removeItem(`parq_slots_${clientId}`);
    }
  };

  // Toggle client status (Connected vs Disabled)
  const handleToggleClientStatus = async (client) => {
    const newStatus = client.status === 'Disabled' ? 'Connected' : 'Disabled';
    const actionDesc = newStatus === 'Disabled' ? 'disable access for' : 're-enable access for';
    
    if (window.confirm(`Are you sure you want to ${actionDesc} "${client.name}"?`)) {
      setClients(prev => prev.map(c => c.id === client.id ? { ...c, status: newStatus } : c));

      try {
        const authHeader = await getAuthHeader();
        await fetch(`${API_URL}/clients/${client.id}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            ...authHeader
          },
          body: JSON.stringify({ status: newStatus })
        });
      } catch (err) {
        console.error('Failed to toggle client status:', err);
      }
    }
  };

  // Submit client form
  const handleSaveClient = async (e) => {
    e.preventDefault();
    setValidationError('');

    const trimmedName = formName.trim();
    const trimmedEmail = formEmail.trim().toLowerCase();

    if (!trimmedName) {
      setValidationError('Organization Name is required.');
      return;
    }
    if (!trimmedEmail) {
      setValidationError('Login Email is required.');
      return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmedEmail)) {
      setValidationError('Please provide a valid email address.');
      return;
    }

    if (!editingClient && (!formPassword || formPassword.length < 6)) {
      setValidationError('Password is required and must be at least 6 characters.');
      return;
    }

    setIsSubmitting(true);

    try {
      if (!editingClient) {
        // Create new client
        const payload = {
          name: trimmedName,
          email: trimmedEmail,
          password: formPassword,
          phone: formPhone.trim(),
          location: formLocation.trim(),
          status: formStatus
        };

        const authHeader = await getAuthHeader();
        const res = await fetch(`${API_URL}/clients`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            ...authHeader
          },
          body: JSON.stringify(payload)
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to create client.');
        }

        // Add to state
        setClients(prev => [data, ...prev]);
        setIsModalOpen(false);

        // Open Success Panel with credentials (Requirement #9)
        const fullDashboardUrl = `${userDashboardBase}${data.dashboard_url || `/client/${data.dashboard_key}`}`;
        setSuccessModalData({
          name: data.name,
          email: data.email,
          password: formPassword,
          dashboardKey: data.dashboard_key,
          dashboardUrl: fullDashboardUrl
        });
      } else {
        // Edit client
        const payload = {
          name: trimmedName,
          email: trimmedEmail,
          phone: formPhone.trim(),
          location: formLocation.trim(),
          status: formStatus
        };

        const authHeader = await getAuthHeader();
        const res = await fetch(`${API_URL}/clients/${editingClient.id}`, {
          method: 'PUT',
          headers: { 
            'Content-Type': 'application/json',
            ...authHeader
          },
          body: JSON.stringify(payload)
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to update client.');
        }

        setClients(prev => prev.map(c => c.id === editingClient.id ? { ...c, ...data } : c));
        setIsModalOpen(false);
      }
    } catch (err) {
      setValidationError(err.message || 'Operation failed. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle password reset
  const handleRegeneratePassword = async () => {
    if (!resetModalClient) return;
    setIsResetting(true);
    try {
      const authHeader = await getAuthHeader();
      const res = await fetch(`${API_URL}/clients/${resetModalClient.id}/reset-password`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...authHeader
        }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reset password.');
      setResetSuccessData(data);
    } catch (err) {
      alert(`Error: ${err.message}`);
    } finally {
      setIsResetting(false);
    }
  };

  // Helper: Copy text to clipboard
  const copyToClipboard = (text, setCopiedFn) => {
    navigator.clipboard.writeText(text);
    setCopiedFn(true);
    setTimeout(() => setCopiedFn(false), 2200);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Client Management</h1>
          <p className="page-subtitle">
            Manage multi-tenant organizations, generate secure client-specific URLs, and provision client access credentials.
          </p>
        </div>
        <button className="btn btn-primary" onClick={handleOpenAddModal}>
          <Users size={16} /> Add New Client
        </button>
      </div>

      <div className="panel">
        <table className="data-table">
          <thead>
            <tr>
              <th>Client Name</th>
              <th>Login Email</th>
              <th>Status</th>
              <th>Managed Slots</th>
              <th>Unique Dashboard Link</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {clients.length === 0 ? (
              <tr>
                <td colSpan="6">
                  <div className="empty-message">No clients registered yet. Click "Add New Client" above to get started.</div>
                </td>
              </tr>
            ) : (
              clients.map((client) => {
                const clientKey = client.dashboard_key || client.dashboard_token || client.id;
                const fullClientUrl = `${userDashboardBase}/client/${clientKey}`;
                const isCopied = copiedRowKey === client.id;

                return (
                  <tr key={client.id}>
                    <td>
                      <div 
                        onClick={() => navigate(`/clients/${client.id}`)}
                        style={{ fontWeight: 600, color: 'var(--primary-accent)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
                        title="Click to Manage Client"
                      >
                        {client.name}
                      </div>
                      <div style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                        {client.id} {client.location ? `• ${client.location}` : ''}
                      </div>
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                      {client.email || '—'}
                    </td>
                    <td>
                      <span className={`badge ${client.status === 'Connected' || client.status === 'Active' ? 'empty' : 'occupied'}`}>
                        {client.status || 'Connected'}
                      </span>
                    </td>
                    <td>{client.slots || 0}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <code style={{ 
                          fontSize: '0.78rem', 
                          background: 'var(--bg-card)', 
                          padding: '0.2rem 0.5rem', 
                          borderRadius: '4px',
                          border: '1px solid var(--surface-border)',
                          color: 'var(--primary-color)'
                        }}>
                          /client/{clientKey}
                        </code>
                        <button 
                          className="btn-icon" 
                          title="Copy Full Dashboard URL"
                          onClick={() => {
                            navigator.clipboard.writeText(fullClientUrl);
                            setCopiedRowKey(client.id);
                            setTimeout(() => setCopiedRowKey(null), 2000);
                          }}
                        >
                          {isCopied ? <Check size={14} style={{ color: '#22c55e' }} /> : <Copy size={14} />}
                        </button>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        {/* Manage Client (Opens Client Detail Page) */}
                        <button 
                          className="btn btn-secondary" 
                          style={{ 
                            padding: '0.35rem 0.65rem', 
                            fontSize: '0.78rem', 
                            display: 'inline-flex', 
                            alignItems: 'center', 
                            gap: '0.35rem', 
                            fontWeight: 600,
                            borderColor: 'var(--primary-accent)',
                            color: 'var(--primary-accent)'
                          }}
                          onClick={() => navigate(`/clients/${client.id}`)}
                          title="Manage Client Slots & Devices"
                        >
                          <Settings size={13} /> Manage
                        </button>

                        {/* Open Client Dashboard */}
                        <a 
                          href={fullClientUrl} 
                          target="_blank" 
                          rel="noopener noreferrer"
                          className="btn btn-secondary"
                          style={{ 
                            padding: '0.35rem 0.65rem', 
                            fontSize: '0.78rem', 
                            display: 'inline-flex', 
                            alignItems: 'center', 
                            gap: '0.35rem' 
                          }}
                          title="Open Client Dashboard"
                        >
                          <ExternalLink size={13} /> Open
                        </a>

                        {/* Reset Password */}
                        <button 
                          className="btn-icon" 
                          title="Reset Password"
                          onClick={() => {
                            setResetModalClient(client);
                            setResetSuccessData(null);
                          }}
                        >
                          <Key size={15} />
                        </button>

                        {/* Enable/Disable Toggle */}
                        <button 
                          className="btn-icon" 
                          title={client.status === 'Disabled' ? 'Enable Client' : 'Disable Client'}
                          onClick={() => handleToggleClientStatus(client)}
                          style={{ color: client.status === 'Disabled' ? '#ef4444' : 'inherit' }}
                        >
                          <Power size={15} />
                        </button>

                        {/* Edit Client */}
                        <button 
                          className="btn-icon" 
                          title="Edit Client"
                          onClick={() => handleOpenEditModal(client)}
                        >
                          <Edit2 size={15} />
                        </button>

                        {/* Delete Client */}
                        <button 
                          className="btn-icon btn-danger-text" 
                          title="Delete Client"
                          onClick={() => handleDeleteClient(client.id, client.name)}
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

      {/* ======================================================= */}
      {/* Add / Edit Client Modal                                 */}
      {/* ======================================================= */}
      {isModalOpen && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                {editingClient ? (
                  <><Edit2 size={18} style={{ color: 'var(--primary-accent)' }} /> Edit Client Information</>
                ) : (
                  <><Users size={18} style={{ color: 'var(--primary-accent)' }} /> Provision New Client & Credentials</>
                )}
              </h3>
              <button className="modal-close" onClick={() => setIsModalOpen(false)} aria-label="Close modal">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveClient} className="auth-form">
              {validationError && (
                <div className="auth-error">
                  <AlertCircle size={16} style={{ marginRight: '0.5rem', flexShrink: 0 }} />
                  {validationError}
                </div>
              )}

              <div className="form-group">
                <label>Organization / Client Name <span className="req">*</span></label>
                <input 
                  type="text"
                  className="input-field"
                  placeholder="e.g. Southside Garage Ltd"
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Login Email <span className="req">*</span></label>
                <input 
                  type="email"
                  className="input-field"
                  placeholder="e.g. client@southside.com"
                  value={formEmail}
                  onChange={e => setFormEmail(e.target.value)}
                  required
                />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  This will be the pre-created login account for this client.
                </span>
              </div>

              {!editingClient && (
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label>Client Login Password <span className="req">*</span></label>
                    <button 
                      type="button" 
                      onClick={() => setFormPassword(generateStrongPassword())}
                      style={{ 
                        background: 'transparent', 
                        border: 'none', 
                        color: 'var(--primary-accent)', 
                        fontSize: '0.75rem', 
                        fontWeight: 600,
                        cursor: 'pointer',
                        padding: 0
                      }}
                    >
                      Generate Strong
                    </button>
                  </div>
                  <div style={{ position: 'relative' }}>
                    <input 
                      type={showPassword ? 'text' : 'password'}
                      className="input-field"
                      placeholder="Minimum 6 characters"
                      value={formPassword}
                      onChange={e => setFormPassword(e.target.value)}
                      required
                      style={{ paddingRight: '2.5rem' }}
                    />
                    <button 
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      style={{ 
                        position: 'absolute', 
                        right: '0.75rem', 
                        top: '50%', 
                        transform: 'translateY(-50%)', 
                        background: 'transparent', 
                        border: 'none', 
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center'
                      }}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
              )}

              <div className="form-grid-2">
                <div className="form-group">
                  <label>Phone Number</label>
                  <input 
                    type="text"
                    className="input-field"
                    placeholder="+1 555-0199"
                    value={formPhone}
                    onChange={e => setFormPhone(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>Location / Facility</label>
                  <input 
                    type="text"
                    className="input-field"
                    placeholder="Bay Area Lot B"
                    value={formLocation}
                    onChange={e => setFormLocation(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Access Status</label>
                <select 
                  className="filter-select"
                  value={formStatus}
                  onChange={e => setFormStatus(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="Connected">Active / Connected</option>
                  <option value="Disabled">Disabled (Suspended)</option>
                </select>
              </div>

              <div className="modal-footer">
                <button 
                  type="button" 
                  className="btn btn-secondary" 
                  onClick={() => setIsModalOpen(false)}
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
                  {isSubmitting ? 'Saving...' : (editingClient ? 'Save Changes' : 'Create Client & Credentials')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================= */}
      {/* Client Created Success Panel (Requirement #9)           */}
      {/* ======================================================= */}
      {successModalData && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px' }}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ 
                width: '48px', 
                height: '48px', 
                borderRadius: '50%', 
                background: 'rgba(34, 197, 94, 0.15)', 
                display: 'inline-flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                color: '#22c55e',
                marginBottom: '0.75rem'
              }}>
                <ShieldCheck size={28} />
              </div>
              <h3 className="modal-title" style={{ fontSize: '1.3rem' }}>Client Created Successfully!</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.25rem' }}>
                Secure client access link and authentication credentials have been generated.
              </p>
            </div>

            <div style={{ 
              background: 'var(--bg-card)', 
              border: '1px solid var(--surface-border)', 
              borderRadius: '12px', 
              padding: '1.25rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem'
            }}>
              <div>
                <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                  Organization:
                </span>
                <div style={{ fontSize: '1.05rem', fontWeight: 600 }}>{successModalData.name}</div>
              </div>

              <div>
                <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                  Unique Dashboard URL:
                </span>
                <div style={{ 
                  display: 'flex', 
                  alignItems: 'center', 
                  gap: '0.5rem', 
                  marginTop: '0.25rem',
                  background: 'var(--surface-color)',
                  padding: '0.5rem 0.75rem',
                  borderRadius: '6px',
                  border: '1px solid var(--surface-border)'
                }}>
                  <code style={{ fontSize: '0.85rem', wordBreak: 'break-all', flex: 1, color: 'var(--primary-color)' }}>
                    {successModalData.dashboardUrl}
                  </code>
                  <button 
                    type="button"
                    className="btn-icon"
                    onClick={() => copyToClipboard(successModalData.dashboardUrl, setCopiedUrl)}
                    title="Copy Dashboard URL"
                  >
                    {copiedUrl ? <Check size={16} style={{ color: '#22c55e' }} /> : <Copy size={16} />}
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                    Login Email:
                  </span>
                  <div style={{ 
                    fontFamily: 'var(--font-mono)', 
                    fontSize: '0.9rem', 
                    marginTop: '0.25rem',
                    background: 'var(--surface-color)',
                    padding: '0.5rem',
                    borderRadius: '6px',
                    border: '1px solid var(--surface-border)',
                    wordBreak: 'break-all'
                  }}>
                    {successModalData.email}
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                      Initial Password:
                    </span>
                    <button 
                      type="button" 
                      onClick={() => setShowSuccessPassword(!showSuccessPassword)}
                      style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 0 }}
                    >
                      {showSuccessPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                  <div style={{ 
                    fontFamily: 'var(--font-mono)', 
                    fontSize: '0.9rem', 
                    marginTop: '0.25rem',
                    background: 'var(--surface-color)',
                    padding: '0.5rem',
                    borderRadius: '6px',
                    border: '1px solid var(--surface-border)'
                  }}>
                    {showSuccessPassword ? successModalData.password : '••••••••••••'}
                  </div>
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
              marginTop: '1.25rem'
            }}>
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>Save this password. It will not be shown again.</span>
            </div>

            <div style={{ 
              display: 'flex', 
              flexDirection: 'column', 
              gap: '0.5rem', 
              marginTop: '1.25rem' 
            }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                <button 
                  className="btn btn-secondary"
                  onClick={() => {
                    const text = `Client Name: ${successModalData.name}\nLogin Email: ${successModalData.email}\nInitial Password: ${successModalData.password}\nClient Dashboard URL: ${successModalData.dashboardUrl}`;
                    copyToClipboard(text, setCopiedCredentials);
                  }}
                >
                  {copiedCredentials ? <Check size={16} style={{ color: '#22c55e' }} /> : <Copy size={16} />}
                  {copiedCredentials ? 'Copied!' : 'Copy Credentials'}
                </button>

                <a 
                  href={successModalData.dashboardUrl} 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="btn btn-primary"
                  style={{ textAlign: 'center', textDecoration: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  <ExternalLink size={16} style={{ marginRight: '0.4rem' }} /> Open Dashboard
                </a>
              </div>

              <button 
                className="btn btn-secondary"
                onClick={() => {
                  setSuccessModalData(null);
                  setFormPassword('');
                }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================= */}
      {/* Password Reset Confirmation & Success Modal             */}
      {/* ======================================================= */}
      {resetModalClient && (
        <div className="modal-overlay">
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '480px' }}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: resetSuccessData ? '#16a34a' : 'inherit' }}>
                {resetSuccessData ? (
                  <>
                    <ShieldCheck size={20} /> Password Reset Successfully
                  </>
                ) : (
                  <>
                    <Key size={18} style={{ color: 'var(--primary-accent)' }} /> Reset Client Password?
                  </>
                )}
              </h3>
              <button 
                className="modal-close" 
                onClick={() => {
                  setResetModalClient(null);
                  setResetSuccessData(null);
                }}
                disabled={isResetting}
              >
                <X size={18} />
              </button>
            </div>

            {!resetSuccessData ? (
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
                    <strong>{resetModalClient.name}</strong>
                  </div>
                  <div style={{ fontSize: '0.85rem' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Client Email: </span>
                    <code style={{ fontFamily: 'var(--font-mono)' }}>{resetModalClient.email || resetModalClient.id}</code>
                  </div>
                </div>

                <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', lineHeight: '1.5', marginBottom: '1.25rem' }}>
                  This will invalidate the client's current password and generate a new temporary password.
                </p>

                <div className="modal-footer" style={{ borderTop: 'none', padding: 0, display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                  <button 
                    type="button" 
                    className="btn btn-secondary" 
                    onClick={() => {
                      setResetModalClient(null);
                      setResetSuccessData(null);
                    }}
                    disabled={isResetting}
                  >
                    Cancel
                  </button>
                  <button 
                    type="button" 
                    className="btn btn-primary" 
                    onClick={handleRegeneratePassword}
                    disabled={isResetting}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                  >
                    {isResetting ? <RefreshCw size={14} className="animate-spin" /> : <Key size={14} />}
                    {isResetting ? 'Resetting...' : 'Reset Password'}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ padding: '0.5rem 0' }}>
                <div style={{ 
                  background: 'var(--bg-card)', 
                  border: '1px solid var(--surface-border)', 
                  borderRadius: '10px', 
                  padding: '1.25rem',
                  marginBottom: '1rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem'
                }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.25rem' }}>
                      Login Email:
                    </div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                      {resetSuccessData.email}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.25rem' }}>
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
                      const clientUrl = `${userDashboardBase}/client/${resetModalClient.dashboard_key || resetModalClient.id}`;
                      const text = `Login Email:\n${resetSuccessData.email}\n\nNew Temporary Password:\n${resetSuccessData.new_password}\n\nClient Dashboard URL:\n${clientUrl}`;
                      copyToClipboard(text, setCopiedResetCreds);
                    }}
                  >
                    {copiedResetCreds ? <Check size={14} style={{ color: '#22c55e' }} /> : <Copy size={14} />}
                    {copiedResetCreds ? 'Copied!' : 'Copy Credentials'}
                  </button>
                  <button 
                    type="button"
                    className="btn btn-primary" 
                    onClick={() => {
                      setResetModalClient(null);
                      setResetSuccessData(null);
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
