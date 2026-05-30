import React, { createContext, useState, useContext, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../supabaseClient';

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isSupabaseConfigured) {
      // 1. Get initial session
      supabase.auth.getSession().then(({ data: { session } }) => {
        if (session) {
          setUser({
            id: session.user.id,
            email: session.user.email,
            name: session.user.user_metadata?.name || 'Admin User',
            token: session.access_token,
            raw: session.user
          });
        } else {
          setUser(null);
        }
        setLoading(false);
      });

      // 2. Listen for auth changes
      const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session) {
          setUser({
            id: session.user.id,
            email: session.user.email,
            name: session.user.user_metadata?.name || 'Admin User',
            token: session.access_token,
            raw: session.user
          });
        } else {
          setUser(null);
        }
        setLoading(false);
      });

      return () => subscription.unsubscribe();
    } else {
      // Local Mock Mode
      const storedUser = localStorage.getItem('parq_admin_user');
      if (storedUser) {
        setUser(JSON.parse(storedUser));
      }
      setLoading(false);
    }
  }, []);

  const login = async (email, password) => {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        
        const adminUser = {
          id: data.user.id,
          email: data.user.email,
          name: data.user.user_metadata?.name || 'Admin User'
        };
        setUser(adminUser);
        return { success: true };
      } catch (error) {
        console.error('Supabase Login Error:', error.message);
        return { success: false, error: error.message };
      }
    } else {
      // Mock login logic
      const mockUser = { id: 1, email, name: 'Admin User' };
      localStorage.setItem('parq_admin_user', JSON.stringify(mockUser));
      setUser(mockUser);
      return { success: true };
    }
  };

  const signup = async (name, email, password) => {
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: { name }
          }
        });
        if (error) throw error;
        
        // Supabase sometimes requires email verification, check if session exists immediately
        if (data.session) {
          const adminUser = {
            id: data.user.id,
            email: data.user.email,
            name: name
          };
          setUser(adminUser);
          return { success: true };
        } else {
          return { 
            success: true, 
            message: 'Sign up successful! Please check your email for a verification link.' 
          };
        }
      } catch (error) {
        console.error('Supabase Signup Error:', error.message);
        return { success: false, error: error.message };
      }
    } else {
      // Mock signup logic
      const mockUser = { id: Date.now(), email, name };
      localStorage.setItem('parq_admin_user', JSON.stringify(mockUser));
      setUser(mockUser);
      return { success: true };
    }
  };

  const logout = async () => {
    if (isSupabaseConfigured) {
      await supabase.auth.signOut();
    } else {
      localStorage.removeItem('parq_admin_user');
    }
    setUser(null);
  };

  const value = {
    user,
    login,
    signup,
    logout,
    loading
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
};
