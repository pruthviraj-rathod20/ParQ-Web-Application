import React, { useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Car, Mail, Lock, ArrowRight } from 'lucide-react';

export default function Auth() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  
  const { user, login } = useAuth();
  const navigate = useNavigate();

  // If already logged in, redirect to dashboard
  if (user) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!email || !password) {
      return setError('Please fill in all fields.');
    }

    const res = await login(email, password);

    if (res.success) {
      if (res.message) {
        alert(res.message); // For email verification alerts
      }
      navigate('/');
    } else {
      setError(res.error || 'Authentication failed. Please try again.');
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        <div className="auth-left">
          <div className="auth-brand">
            <img src="/logo.png" alt="ParQ Logo" className="brand-logo" style={{ height: '36px' }} />
            <h1>ParQ</h1>
            <p>Admin Portal</p>
          </div>
          <div className="auth-illustration">
            <div className="glow-orb"></div>
          </div>
        </div>
        
        <div className="auth-right">
          <div className="auth-header">
            <h2>Welcome Back</h2>
            <p>Enter your credentials to access the dashboard.</p>
          </div>

          <form onSubmit={handleSubmit} className="auth-form">
            {error && <div className="auth-error">{error}</div>}

            <div className="form-group">
              <label>Email Address</label>
              <div className="input-with-icon">
                <Mail size={18} />
                <input 
                  type="email" 
                  placeholder="admin@parq.com" 
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group">
              <label>Password</label>
              <div className="input-with-icon">
                <Lock size={18} />
                <input 
                  type="password" 
                  placeholder="••••••••" 
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>

            <button type="submit" className="btn btn-primary auth-btn">
              Sign In <ArrowRight size={18} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
