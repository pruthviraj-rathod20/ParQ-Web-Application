import React, { useState } from 'react';
import { Save, Shield, Bell, Palette, Check } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

export default function Settings() {
  const { theme, setTheme, saveTheme } = useTheme();
  const [saved, setSaved] = useState(false);

  const handleThemeChange = (newTheme) => {
    setTheme(newTheme);
  };

  const handleSave = () => {
    saveTheme(theme);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Configure global application preferences and security.</p>
        </div>
        <button className="btn btn-primary" onClick={handleSave}>
          {saved ? <><Check size={16} /> Saved Successfully</> : <><Save size={16} /> Save Changes</>}
        </button>
      </div>

      <div className="form-grid-2" style={{ alignItems: 'start' }}>
        {/* Account Security */}
        <div className="panel">
          <div className="panel-title">
            <Shield size={18} style={{ color: 'var(--primary-accent)' }} /> Account Security
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
            Manage administrative credentials and security settings.
          </p>

          <div className="form-group" style={{ marginBottom: '1.25rem' }}>
            <label>Admin Email</label>
            <input className="input-field" type="email" defaultValue="admin@parq.com" />
          </div>

          <div className="form-group" style={{ marginBottom: '1.25rem' }}>
            <label>Current Password</label>
            <input className="input-field" type="password" placeholder="••••••••" />
          </div>

          <div className="form-group">
            <label>New Password</label>
            <input className="input-field" type="password" placeholder="••••••••" />
          </div>
        </div>

        {/* Notifications & Appearance */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Notifications */}
          <div className="panel">
            <div className="panel-title">
              <Bell size={18} style={{ color: 'var(--primary-accent)' }} /> Notifications
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1rem' }}>
              Choose which automated alerts you receive.
            </p>

            <div className="settings-toggle">
              <div>
                <div style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.9rem' }}>Email Alerts on Device Failure</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Trigger instant notice when telemetry times out</div>
              </div>
              <input type="checkbox" defaultChecked />
            </div>

            <div className="settings-toggle">
              <div>
                <div style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.9rem' }}>Daily Summary Report</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Receive daily occupancy analysis digest</div>
              </div>
              <input type="checkbox" defaultChecked />
            </div>
          </div>

          {/* Appearance */}
          <div className="panel">
            <div className="panel-title">
              <Palette size={18} style={{ color: 'var(--primary-accent)' }} /> Appearance
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
              Customize the interface theme. Selection will preview immediately.
            </p>

            <div className="form-group">
              <label>Theme</label>
              <select 
                className="input-field" 
                value={theme}
                onChange={(e) => handleThemeChange(e.target.value)}
              >
                <option value="dark">Dark Mode</option>
                <option value="light">Light Mode</option>
                <option value="system">System Default</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
