import React, { useState, useEffect, useRef, useMemo } from 'react';
import { BrowserRouter, Routes, Route, useParams, useNavigate, useLocation } from 'react-router-dom';
import mqtt from 'mqtt';
import { 
  CarFront, 
  Radio, 
  Lock, 
  Eye, 
  EyeOff, 
  LogOut, 
  ShieldAlert, 
  AlertTriangle, 
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  Wrench
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import carParkedImg from './assets/car_parked.png';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001/api';

/**
 * Natural sorting comparator for parking slots (e.g. A1, A2, A3, A4, A5, A10, etc.)
 * Compares alphanumeric slot strings naturally so that numeric tokens are sorted
 * by value (e.g. A2 before A10) rather than standard ASCII order.
 */
const naturalSlotCompare = (a, b) => {
  const extractKey = (item) => {
    if (!item) return '';
    if (Array.isArray(item)) {
      return String(item[0] || (item[1] && (item[1].slot_number || item[1].name)) || '');
    }
    if (typeof item === 'object') {
      return String(item.slot_number || item.name || item.id || '');
    }
    return String(item);
  };

  const aName = extractKey(a);
  const bName = extractKey(b);

  return aName.localeCompare(bName, undefined, {
    numeric: true,
    sensitivity: 'base'
  });
};

/**
 * Root Application Router
 */
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/client/:dashboardKey" element={<ClientDashboardView />} />
        <Route path="/login" element={<ClientLoginRedirect />} />
        <Route path="*" element={<FallbackEntryView />} />
      </Routes>
    </BrowserRouter>
  );
}

/**
 * Redirect /login helper
 */
function ClientLoginRedirect() {
  const urlParams = new URLSearchParams(window.location.search);
  const key = urlParams.get('key') || urlParams.get('token') || urlParams.get('clientId') || 'c_ICEM01';
  return <ClientDashboardView overrideKey={key} />;
}

/**
 * Fallback entry view for root "/" or legacy "?token=" links
 */
function FallbackEntryView() {
  const navigate = useNavigate();
  const urlParams = new URLSearchParams(window.location.search);
  const legacyToken = urlParams.get('token') || urlParams.get('clientId');
  const [manualKey, setManualKey] = useState('');

  useEffect(() => {
    if (legacyToken) {
      navigate(`/client/${legacyToken}`, { replace: true });
    }
  }, [legacyToken, navigate]);

  return (
    <div className="client-auth-wrapper">
      <div className="client-login-card" style={{ maxWidth: '480px', textAlign: 'center' }}>
        <img src="/logo.png" alt="ParQ Logo" className="client-login-logo" style={{ margin: '0 auto 1rem' }} />
        <h2 className="client-login-title">ParQ Client Portal</h2>
        <p className="client-login-sub" style={{ marginBottom: '1.5rem' }}>
          Please access your parking monitor using your dedicated client link provided by the system administrator.
        </p>

        <form onSubmit={(e) => {
          e.preventDefault();
          if (manualKey.trim()) {
            navigate(`/client/${manualKey.trim()}`);
          }
        }} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div className="auth-field-group" style={{ textAlign: 'left' }}>
            <label>Dashboard Key or Organization ID</label>
            <input 
              type="text" 
              className="auth-input" 
              placeholder="e.g. c_7F82KQ"
              value={manualKey}
              onChange={(e) => setManualKey(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="auth-btn-primary">
            Proceed to Dashboard <ArrowRight size={16} />
          </button>
        </form>
      </div>
    </div>
  );
}

/**
 * Main Client-Specific Dashboard & Login View
 */
function ClientDashboardView({ overrideKey }) {
  const params = useParams();
  const location = useLocation();
  const dashboardKey = overrideKey || params.dashboardKey;

  // Authentication & Session States
  const [session, setSession] = useState(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);

  // Client Metadata & Authorization States
  const [clientMeta, setClientMeta] = useState(null); // Basic info from /api/client/resolve/:key
  const [dashboardData, setDashboardData] = useState(null); // Full data from /api/client/dashboard/:key
  const [isLoadingDashboard, setIsLoadingDashboard] = useState(false);
  const [accessDeniedError, setAccessDeniedError] = useState(null);
  const [accountDisabled, setAccountDisabled] = useState(false);
  const [notFoundError, setNotFoundError] = useState(false);

  // Login Form States
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Live Slot Management
  const [slots, setSlots] = useState({});
  const [status, setStatus] = useState('Connecting...');
  const slotsRef = useRef(slots);

  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  const nowTime = () => {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  // Naturally sorted slots array (A1, A2, A3, A4, A5, A10, etc.)
  // Automatically re-evaluates whenever slots are loaded or updated in real-time
  // (via Initial fetch, Supabase Realtime, MQTT, or 5-second polling).
  // Ensures slot card position NEVER changes when slot status flips between Empty and Occupied.
  const sortedSlots = useMemo(() => {
    return Object.values(slots).sort(naturalSlotCompare);
  }, [slots]);

  const formatSlotsData = (slotsList) => {
    const sorted = [...(slotsList || [])].sort(naturalSlotCompare);
    const map = {};
    sorted.forEach(s => {
      const isMaint = s.status === 2 || String(s.label || '').toLowerCase() === 'maintenance';
      const isOcc = !isMaint && (s.status === 1 || String(s.label || '').toLowerCase() === 'occupied');
      const dist = isMaint ? 'Unavailable' : ((s.distance !== undefined && s.distance !== null && s.distance !== '—' && s.distance !== '' && s.distance !== 'Unavailable') ? String(s.distance) : '—');
      const label = isMaint ? 'Maintenance' : (s.label || (isOcc ? 'Occupied' : 'Empty'));
      const timeStr = s.last_seen ? new Date(s.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Live';
      map[s.slot_number] = {
        id: s.id,
        slot_number: s.slot_number,
        device_id: s.device_id || null,
        status: isMaint ? 2 : (isOcc ? 1 : 0),
        distance: dist,
        label: label,
        lastSeen: timeStr
      };
    });
    return map;
  };

  // 1. Initial Session Check & Auth Listener
  useEffect(() => {
    let isMounted = true;

    if (isSupabaseConfigured && supabase) {
      supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
        if (!isMounted) return;
        setSession(currentSession);
        setIsCheckingAuth(false);
      });

      const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, currentSession) => {
        if (!isMounted) return;
        setSession(currentSession);
        setIsCheckingAuth(false);
      });

      return () => {
        isMounted = false;
        subscription.unsubscribe();
      };
    } else {
      // Mock session fallback
      const stored = localStorage.getItem('parq_client_session');
      if (stored) {
        setSession(JSON.parse(stored));
      }
      setIsCheckingAuth(false);
    }
  }, []);

  // 2. Fetch Public Client Metadata (for Login Header / Branding)
  useEffect(() => {
    if (!dashboardKey) return;

    const fetchClientMeta = async () => {
      try {
        const res = await fetch(`${API_URL}/client/resolve/${dashboardKey}`);
        if (res.ok) {
          const data = await res.json();
          setClientMeta(data);
          setNotFoundError(false);
        } else if (res.status === 404) {
          setNotFoundError(true);
        }
      } catch (err) {
        console.warn('Failed to resolve client metadata:', err);
      }
    };

    fetchClientMeta();
  }, [dashboardKey]);

  // 3. Authenticated Dashboard Data Loader (Server-Side Authorization Enforced)
  const fetchDashboardData = async (activeSession) => {
    if (!dashboardKey || !activeSession) return;
    setIsLoadingDashboard(true);
    setAccessDeniedError(null);
    setAccountDisabled(false);

    try {
      const token = activeSession.access_token || '';
      const res = await fetch(`${API_URL}/client/dashboard/${dashboardKey}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      const data = await res.json();

      if (res.status === 403) {
        if (data.disabled) {
          setAccountDisabled(true);
        } else {
          setAccessDeniedError(data.error || 'Access Denied: You do not have permission to view this client dashboard.');
        }
        setDashboardData(null);
        setIsLoadingDashboard(false);
        return;
      }

      if (res.status === 404) {
        setNotFoundError(true);
        setDashboardData(null);
        setIsLoadingDashboard(false);
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || 'Failed to load dashboard.');
      }

      // Authorization Passed!
      setDashboardData(data);
      setAccessDeniedError(null);
      setAccountDisabled(false);
      setStatus(data.status === 'Disconnected' ? 'Disabled by Admin' : 'Live');

      if (data.slots && Array.isArray(data.slots)) {
        setSlots(formatSlotsData(data.slots));
      }
    } catch (err) {
      console.error('Error fetching dashboard data:', err);
      setAccessDeniedError(err.message);
    } finally {
      setIsLoadingDashboard(false);
    }
  };

  useEffect(() => {
    if (session) {
      fetchDashboardData(session);
    } else {
      setDashboardData(null);
      setAccessDeniedError(null);
      setAccountDisabled(false);
    }
  }, [session, dashboardKey]);

  // 4. Background Polling Fallback (Every 5 seconds)
  useEffect(() => {
    if (!session || !dashboardData || accountDisabled || accessDeniedError) return;

    const interval = setInterval(async () => {
      try {
        const token = session.access_token || '';
        const res = await fetch(`${API_URL}/client/dashboard/${dashboardKey}/slots`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });

        if (res.ok) {
          const freshSlots = await res.json();
          if (Array.isArray(freshSlots) && freshSlots.length > 0) {
            setSlots(prev => {
              const updated = { ...prev };
              freshSlots.forEach(s => {
                const isMaint = s.status === 2 || String(s.label || '').toLowerCase() === 'maintenance';
                const isOcc = !isMaint && (s.status === 1 || String(s.label || '').toLowerCase() === 'occupied');
                const dist = isMaint ? 'Unavailable' : ((s.distance !== undefined && s.distance !== null && s.distance !== '—' && s.distance !== '' && s.distance !== 'Unavailable') ? String(s.distance) : '—');
                const label = isMaint ? 'Maintenance' : (s.label || (isOcc ? 'Occupied' : 'Empty'));
                const timeStr = s.last_seen ? new Date(s.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : (updated[s.slot_number]?.lastSeen || 'Live');

                updated[s.slot_number] = {
                  ...(updated[s.slot_number] || {}),
                  id: s.id,
                  slot_number: s.slot_number,
                  device_id: s.device_id || updated[s.slot_number]?.device_id || null,
                  status: isMaint ? 2 : (isOcc ? 1 : 0),
                  distance: dist,
                  label: label,
                  lastSeen: timeStr
                };
              });
              return updated;
            });
          }
        }
      } catch (err) {
        // Silent catch for background poll
      }
    }, 5000);

    return () => clearInterval(interval);
  }, [session, dashboardData, dashboardKey, accountDisabled, accessDeniedError]);

  // 5. Connect to MQTT Broker for Real-Time Telemetry Updates
  useEffect(() => {
    if (!dashboardData || accountDisabled || accessDeniedError) return;

    const brokerUrl = dashboardData.broker_url || 'wss://broker.emqx.io:8084/mqtt';
    const primaryTopic = dashboardData.topic || `parq/${dashboardData.id}/+/status`;

    const mqttClientId = `parq_client_${dashboardData.id}_${Math.random().toString(16).slice(2, 8)}`;
    let mqttClient;

    try {
      mqttClient = mqtt.connect(brokerUrl, {
        clientId: mqttClientId,
        clean: true,
        reconnectPeriod: 4000
      });

      mqttClient.on('connect', () => {
        setStatus('Live');
        mqttClient.subscribe(primaryTopic);
        mqttClient.subscribe(`parq/${dashboardData.id}/#`);
        mqttClient.subscribe('parq/+/status');
      });

      mqttClient.on('message', (topic, payload) => {
        let data = {};
        const strPayload = payload ? payload.toString().trim() : '';
        try {
          data = JSON.parse(strPayload);
        } catch {
          const raw = parseInt(strPayload, 10);
          data = { status: isNaN(raw) ? 0 : raw, distance: '—', label: raw === 1 ? 'Occupied' : 'Empty' };
        }

        // Determine occupancy & distance
        let dist = data.distance !== undefined && data.distance !== null && data.distance !== '' ? String(data.distance) : '—';
        let isOcc = data.status === 1 || data.status === '1' || data.occupied === true || data.label?.toLowerCase() === 'occupied';
        if (data.status === 0 || data.status === '0' || data.label?.toLowerCase() === 'empty') {
          isOcc = false;
        } else if (dist !== '—') {
          const numDist = Number(dist);
          if (!isNaN(numDist) && numDist > 0 && numDist < 350) isOcc = true;
          else if (!isNaN(numDist) && numDist >= 350) isOcc = false;
        }

        const label = data.label || (isOcc ? 'Occupied' : 'Empty');
        const currentSlots = slotsRef.current;
        const currentEntries = Object.entries(currentSlots);

        const payloadDevId = data.device_id || data.deviceId || null;
        const payloadSlotNum = data.slot_number || data.slot || null;

        const parts = topic.split('/').filter(Boolean);
        let topicId = null;
        if (parts.length >= 3 && (parts[parts.length - 1] === 'status' || parts[parts.length - 1] === 'data')) {
          topicId = parts[parts.length - 2];
        } else if (parts.length >= 2) {
          topicId = parts[parts.length - 1];
        }

        let targetSlot = null;
        if (payloadSlotNum && currentSlots[payloadSlotNum]) {
          targetSlot = payloadSlotNum;
        } else if (payloadDevId) {
          const match = currentEntries.find(([_, s]) => s.device_id && s.device_id.toLowerCase() === payloadDevId.toLowerCase());
          if (match) targetSlot = match[0];
        }

        if (!targetSlot && topicId) {
          if (currentSlots[topicId]) {
            targetSlot = topicId;
          } else {
            const match = currentEntries.find(([_, s]) => s.device_id && s.device_id.toLowerCase() === topicId.toLowerCase());
            if (match) targetSlot = match[0];
          }
        }

        if (!targetSlot) {
          if (currentEntries.length === 1) {
            targetSlot = currentEntries[0][0];
          } else {
            targetSlot = topicId || payloadSlotNum || 'slot1';
          }
        }

        if (targetSlot) {
          const currentSlotData = slotsRef.current[targetSlot];
          if (currentSlotData && (currentSlotData.status === 2 || String(currentSlotData.label || '').toLowerCase() === 'maintenance')) {
            // Maintenance status set by Admin MUST NOT be overwritten by incoming telemetry!
            return;
          }

          setSlots(prev => {
            const existing = prev[targetSlot];
            if (existing && (existing.status === 2 || String(existing.label || '').toLowerCase() === 'maintenance')) {
              return prev;
            }
            return {
              ...prev,
              [targetSlot]: {
                ...(existing || { slot_number: targetSlot }),
                status: isOcc ? 1 : 0,
                distance: dist,
                label: label,
                lastSeen: nowTime()
              }
            };
          });
        }
      });

      mqttClient.on('error', (err) => {
        console.warn('MQTT Connection error:', err.message);
      });
    } catch (e) {
      console.warn('MQTT setup failed:', e);
    }

    // 6. Supabase Realtime Channel
    let slotsChannel = null;
    if (isSupabaseConfigured && supabase) {
      slotsChannel = supabase
        .channel(`public:slots:client_id=eq.${dashboardData.id}`)
        .on('postgres_changes', { 
          event: '*', 
          schema: 'public', 
          table: 'slots', 
          filter: `client_id=eq.${dashboardData.id}` 
        }, payload => {
          const updatedSlot = payload.new;
          if (payload.eventType === 'DELETE') {
            setSlots(prev => {
              const copy = { ...prev };
              const entry = Object.entries(copy).find(([k, v]) => v.id === payload.old?.id || k === payload.old?.slot_number);
              if (entry) delete copy[entry[0]];
              return copy;
            });
          } else if (updatedSlot && updatedSlot.slot_number) {
            const isMaint = updatedSlot.status === 2 || String(updatedSlot.label || '').toLowerCase() === 'maintenance';
            const isOcc = !isMaint && (updatedSlot.status === 1 || String(updatedSlot.label || '').toLowerCase() === 'occupied');
            const dist = isMaint ? 'Unavailable' : ((updatedSlot.distance !== undefined && updatedSlot.distance !== null && updatedSlot.distance !== '—' && updatedSlot.distance !== '' && updatedSlot.distance !== 'Unavailable') ? String(updatedSlot.distance) : '—');
            const label = isMaint ? 'Maintenance' : (updatedSlot.label || (isOcc ? 'Occupied' : 'Empty'));
            const timeStr = updatedSlot.last_seen ? new Date(updatedSlot.last_seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Just now';

            setSlots(prev => ({
              ...prev,
              [updatedSlot.slot_number]: {
                id: updatedSlot.id,
                slot_number: updatedSlot.slot_number,
                device_id: updatedSlot.device_id || prev[updatedSlot.slot_number]?.device_id || null,
                status: isMaint ? 2 : (isOcc ? 1 : 0),
                distance: dist,
                label: label,
                lastSeen: timeStr
              }
            }));
          }
        })
        .subscribe();
    }

    return () => {
      if (mqttClient) mqttClient.end();
      if (slotsChannel && supabase) supabase.removeChannel(slotsChannel);
    };
  }, [dashboardData, accountDisabled, accessDeniedError]);

  // Handle Client Login Form Submission
  const handleClientLogin = async (e) => {
    e.preventDefault();
    setLoginError('');

    if (!email.trim() || !password) {
      setLoginError('Please enter both email and password.');
      return;
    }

    setIsLoggingIn(true);

    try {
      if (isSupabaseConfigured && supabase) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim().toLowerCase(),
          password: password
        });

        if (error) {
          throw error;
        }

        setSession(data.session);
      } else {
        // Mock fallback login
        const mockSession = {
          access_token: 'mock-token',
          user: {
            id: 'mock-user',
            email: email.trim(),
            user_metadata: { role: 'client', client_id: dashboardKey }
          }
        };
        localStorage.setItem('parq_client_session', JSON.stringify(mockSession));
        setSession(mockSession);
      }
    } catch (err) {
      setLoginError(err.message || 'Invalid email or password. Please verify your credentials.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Handle Logout
  const handleLogout = async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    localStorage.removeItem('parq_client_session');
    setSession(null);
    setDashboardData(null);
    setAccessDeniedError(null);
    setAccountDisabled(false);
    setPassword('');
  };

  // Total and status counts
  const totalSlots = Object.keys(slots).length;
  const maintenanceSlots = Object.values(slots).filter(s => s.status === 2 || String(s.label || '').toLowerCase() === 'maintenance').length;
  const occupiedSlots = Object.values(slots).filter(s => (s.status === 1 || String(s.label || '').toLowerCase() === 'occupied') && s.status !== 2 && String(s.label || '').toLowerCase() !== 'maintenance').length;
  const emptySlots = Object.values(slots).filter(s => (s.status === 0 || String(s.label || '').toLowerCase() === 'empty') && s.status !== 2 && String(s.label || '').toLowerCase() !== 'maintenance').length;

  // ==========================================
  // VIEW RENDER CONDITIONS
  // ==========================================

  // 1. Loading screen while resolving initial session
  if (isCheckingAuth) {
    return (
      <div className="client-auth-wrapper">
        <div style={{ textAlign: 'center' }}>
          <Radio size={40} style={{ color: 'var(--primary-accent)', animation: 'pulse 1.5s infinite' }} />
          <p style={{ marginTop: '1rem', color: 'var(--text-secondary)' }}>Securing ParQ Connection...</p>
        </div>
      </div>
    );
  }

  // 2. 404 Dashboard Not Found
  if (notFoundError) {
    return (
      <div className="client-auth-wrapper">
        <div className="security-alert-card">
          <div className="security-icon-circle warning">
            <AlertCircle size={32} />
          </div>
          <h2 className="security-title">Dashboard Not Found</h2>
          <p className="security-desc">
            The requested client dashboard identifier (<code>{dashboardKey}</code>) could not be resolved. Please verify the URL provided by your administrator.
          </p>
        </div>
      </div>
    );
  }

  // 3. Unauthenticated -> Render Client Login Screen (Requirement #4)
  if (!session) {
    return (
      <div className="client-auth-wrapper">
        <div className="client-login-card">
          <div className="client-login-header">
            <img src="/logo.png" alt="ParQ Logo" className="client-login-logo" />
            <h2 className="client-login-title">Client Access Portal</h2>
            {clientMeta?.name && (
              <div className="client-login-org">
                {clientMeta.name}
              </div>
            )}
            <p className="client-login-sub">
              Sign in with your pre-provisioned credentials to access your live parking monitor.
            </p>
          </div>

          {loginError && (
            <div className="auth-error-banner" style={{ marginBottom: '1.25rem' }}>
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>{loginError}</span>
            </div>
          )}

          <form onSubmit={handleClientLogin} className="client-login-form">
            <div className="auth-field-group">
              <label>Client Email</label>
              <input 
                type="email" 
                className="auth-input" 
                placeholder="client@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </div>

            <div className="auth-field-group">
              <label>Password</label>
              <div className="auth-password-wrapper">
                <input 
                  type={showPassword ? 'text' : 'password'} 
                  className="auth-input" 
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
                <button 
                  type="button" 
                  className="auth-eye-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button 
              type="submit" 
              className="auth-btn-primary" 
              disabled={isLoggingIn}
            >
              <Lock size={16} />
              {isLoggingIn ? 'Authenticating...' : 'Sign In to Live Monitor'}
            </button>
          </form>

          <p className="auth-footer-notice">
            Client accounts are created and managed by the ParQ System Administrator. If you need assistance with your credentials, please contact support.
          </p>
        </div>
      </div>
    );
  }

  // 4. Loading Authenticated Dashboard
  if (isLoadingDashboard) {
    return (
      <div className="client-auth-wrapper">
        <div style={{ textAlign: 'center' }}>
          <Radio size={40} style={{ color: 'var(--primary-accent)', animation: 'pulse 1.5s infinite' }} />
          <p style={{ marginTop: '1rem', color: 'var(--text-secondary)' }}>Validating Client Authorization...</p>
        </div>
      </div>
    );
  }

  // 5. Account Disabled by Admin Screen (Requirement #17)
  if (accountDisabled) {
    return (
      <div className="client-auth-wrapper">
        <div className="security-alert-card">
          <div className="security-icon-circle danger">
            <AlertTriangle size={32} />
          </div>
          <h2 className="security-title">Account Disabled</h2>
          <p className="security-desc">
            Access to this client dashboard has been suspended by the system administrator. Please contact your administrator to reactivate access.
          </p>
          <button className="auth-btn-primary" onClick={handleLogout} style={{ width: 'auto', margin: '0 auto' }}>
            <LogOut size={16} /> Sign Out
          </button>
        </div>
      </div>
    );
  }

  // 6. Access Denied / Tenant Isolation Violation (Requirement #5)
  if (accessDeniedError) {
    return (
      <div className="client-auth-wrapper">
        <div className="security-alert-card">
          <div className="security-icon-circle danger">
            <ShieldAlert size={34} />
          </div>
          <h2 className="security-title">Access Denied (403)</h2>
          <p className="security-desc">
            You are currently signed in as <strong>{session?.user?.email}</strong>. 
            This account is not authorized to view the dashboard for <strong>{clientMeta?.name || dashboardKey}</strong>.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '0.75rem' }}>
            <button className="auth-btn-primary" onClick={handleLogout} style={{ width: 'auto' }}>
              <LogOut size={16} /> Switch Account / Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 7. Full Authenticated Live Parking Monitor (Requirement #11)
  return (
    <div className="app-container">
      {/* Topbar with Client Branding & Logout */}
      <div className="topbar">
        <div className="brand">
          <img src="/logo.png" alt="ParQ Logo" className="brand-logo" />
          ParQ <span>Monitor</span>
          {dashboardData?.name && (
            <span style={{ 
              fontSize: '0.85rem', 
              color: 'var(--text-secondary)', 
              marginLeft: '0.75rem', 
              borderLeft: '1px solid var(--surface-border)', 
              paddingLeft: '0.75rem',
              fontWeight: 600
            }}>
              {dashboardData.name}
            </span>
          )}
        </div>

        <div className="topbar-right">
          <div className="status-pill">
            <div className={`status-dot ${status === 'Live' ? 'connected' : 'error'}`}></div>
            {status}
          </div>

          {session?.user?.email && (
            <span className="user-email-pill" title={`Authenticated as ${session.user.email}`}>
              {session.user.email}
            </span>
          )}

          <button 
            className="btn-logout" 
            onClick={handleLogout}
            title="Sign out of client monitor"
          >
            <LogOut size={14} /> Log Out
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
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
        <div className="summary-card">
          <div className="summary-label">Maintenance</div>
          <div className="summary-value val-maint">{maintenanceSlots}</div>
        </div>
      </div>

      {/* Live Slot Grid Display */}
      {status === 'Disabled by Admin' ? (
        <div className="empty-state">
          <Radio size={48} style={{ color: 'var(--occupied-text)', marginBottom: '1.5rem', opacity: 0.6 }} />
          <h3>Connection Suspended</h3>
          <p>This live monitor has been disconnected by the system administrator.</p>
        </div>
      ) : totalSlots === 0 ? (
        <div className="empty-state">
          <Radio size={48} style={{ color: 'var(--primary-color)', marginBottom: '1.5rem', opacity: 0.8, animation: 'pulse 2s infinite' }} />
          <h3>Awaiting Sensors...</h3>
          <p>
            Connection established for <strong>{dashboardData?.name}</strong>. Standing by for incoming slot data. 
            Ensure slots have been registered in the admin console.
          </p>
        </div>
      ) : (
        <div className="slot-grid">
          {sortedSlots.map((s) => {
            const slotNum = s.slot_number || s.name || s.id;
            const isMaint = s.status === 2 || String(s.label || '').toLowerCase() === 'maintenance';
            const isOcc = !isMaint && (s.status === 1 || String(s.label || '').toLowerCase() === 'occupied');
            return (
              <div key={s.id || slotNum} className={`slot-card ${isMaint ? 'maintenance' : (isOcc ? 'occupied' : 'empty')}`}>
                <div className="slot-head">
                  <span className="slot-name">{String(slotNum).toUpperCase()}</span>
                  <span className="slot-badge">{isMaint ? 'Maintenance' : s.label}</span>
                </div>
                <div className="slot-body">
                  {isMaint ? (
                    <Wrench size={58} className="slot-icon" strokeWidth={1.5} style={{ color: 'var(--maint-text)', opacity: 0.9 }} />
                  ) : isOcc ? (
                    <img src={carParkedImg} className="slot-icon" alt="Occupied" style={{ height: '72px', width: 'auto', objectFit: 'contain' }} />
                  ) : (
                    <CarFront size={64} className="slot-icon" strokeWidth={1.5} />
                  )}
                  <div className="slot-label">{isMaint ? 'Maintenance' : s.label}</div>
                  {s.device_id && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 500, marginTop: '2px' }}>
                      Device: {s.device_id}
                    </div>
                  )}
                  <div className="slot-dist">{isMaint ? 'Unavailable' : (s.distance && s.distance !== '—' && s.distance !== 'Unavailable' ? `${s.distance} mm` : '—')}</div>
                  <div className="slot-time">updated {s.lastSeen}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

