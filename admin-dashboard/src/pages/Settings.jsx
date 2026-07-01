import React, { useState, useEffect } from 'react';
import { Save, Shield, Bell, Palette, Check } from 'lucide-react';

export default function Settings() {
  const [theme, setTheme] = useState('system');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const savedTheme = localStorage.getItem('parq_theme');
    if (savedTheme) {
      setTheme(savedTheme);
    }
  }, []);

  const handleThemeChange = (newTheme) => {
    setTheme(newTheme);
    localStorage.setItem('parq_theme', newTheme);
    const isDark = newTheme === 'dark' || (newTheme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  };

  const handleSave = () => {
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Configure global application preferences.</p>
        </div>
        <button className="btn btn-primary" onClick={handleSave}>
          {saved ? <><Check size={16} /> Saved</> : <><Save size={16} /> Save Changes</>}
        </button>
      </div>

      <div className="form-row">
        {/* Profile Settings */}
        <div className="panel" style={{ flex: 1 }}>
          <div className="panel-title">
            <Shield size={16} /> Account Security
          </div>
          <div className="form-group" style={{ marginBottom: '1rem' }}>
            <label>Admin Email</label>
            <input className="input-field" type="email" defaultValue="admin@parq.com" />
          </div>
          <div className="form-group" style={{ marginBottom: '1rem' }}>
            <label>Current Password</label>
            <input className="input-field" type="password" placeholder="••••••••" />
          </div>
          <div className="form-group">
            <label>New Password</label>
            <input className="input-field" type="password" placeholder="••••••••" />
          </div>
        </div>

        {/* Preferences */}
        <div className="panel" style={{ flex: 1 }}>
          <div className="panel-title">
            <Bell size={16} /> Notifications
          </div>
          <div className="settings-toggle">
            <label>Email Alerts on Device Failure</label>
            <input type="checkbox" defaultChecked />
          </div>
          <div className="settings-toggle">
            <label>Daily Summary Report</label>
            <input type="checkbox" defaultChecked />
          </div>

          <div className="panel-title" style={{ marginTop: '2rem' }}>
            <Palette size={16} /> Appearance
          </div>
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
    </>
  );
}
