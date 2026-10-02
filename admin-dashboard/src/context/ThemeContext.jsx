import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

const ThemeContext = createContext();

const STORAGE_KEY = 'parq_admin_theme';
const LEGACY_STORAGE_KEY = 'parq_theme';

export function ThemeProvider({ children }) {
  // Read initial theme preference: 'dark' | 'light' | 'system'
  const [theme, setThemeState] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light' || saved === 'system') {
        return saved;
      }
    } catch (err) {
      console.warn('[ThemeContext] Failed to read from localStorage:', err);
    }
    return 'system';
  });

  // Calculate effective/resolved theme: 'dark' | 'light'
  const getSystemTheme = useCallback(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'dark'; // safe fallback
  }, []);

  const resolveTheme = useCallback((themeChoice) => {
    if (themeChoice === 'system') {
      return getSystemTheme();
    }
    return themeChoice === 'light' ? 'light' : 'dark';
  }, [getSystemTheme]);

  const [effectiveTheme, setEffectiveTheme] = useState(() => resolveTheme(theme));

  // Helper to apply classes and data attributes to <html>
  const applyThemeToDOM = useCallback((resolved) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const isDark = resolved === 'dark';

    // Apply class for existing css selectors (html.dark)
    root.classList.toggle('dark', isDark);
    root.classList.toggle('light', !isDark);

    // Apply data-theme attribute (Requirement #8)
    root.setAttribute('data-theme', resolved);

    // Set standard browser color-scheme hint
    root.style.colorScheme = resolved;
  }, []);

  // Update theme function (Immediate change & preview, Requirement #6)
  const setTheme = useCallback((newTheme) => {
    if (newTheme !== 'dark' && newTheme !== 'light' && newTheme !== 'system') {
      newTheme = 'system';
    }

    setThemeState(newTheme);

    const resolved = resolveTheme(newTheme);
    setEffectiveTheme(resolved);
    applyThemeToDOM(resolved);

    // Immediate persistence
    try {
      localStorage.setItem(STORAGE_KEY, newTheme);
      localStorage.setItem(LEGACY_STORAGE_KEY, newTheme);
    } catch (err) {
      console.warn('[ThemeContext] Failed to save theme to localStorage:', err);
    }
  }, [resolveTheme, applyThemeToDOM]);

  // Explicit save function for "Save Changes" button (Requirement #7)
  const saveTheme = useCallback((themeToSave) => {
    const val = themeToSave || theme;
    try {
      localStorage.setItem(STORAGE_KEY, val);
      localStorage.setItem(LEGACY_STORAGE_KEY, val);
      return true;
    } catch (err) {
      console.warn('[ThemeContext] Failed to save theme:', err);
      return false;
    }
  }, [theme]);

  // Initial apply on mount
  useEffect(() => {
    const resolved = resolveTheme(theme);
    setEffectiveTheme(resolved);
    applyThemeToDOM(resolved);
  }, []);

  // Dynamic system preference listener (Requirement #3 and #12)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    const handleSystemChange = (e) => {
      // Only react if user has selected 'system'
      if (theme === 'system') {
        const nextResolved = e.matches ? 'dark' : 'light';
        setEffectiveTheme(nextResolved);
        applyThemeToDOM(nextResolved);
      }
    };

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleSystemChange);
    } else if (mediaQuery.addListener) {
      mediaQuery.addListener(handleSystemChange);
    }

    return () => {
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', handleSystemChange);
      } else if (mediaQuery.removeListener) {
        mediaQuery.removeListener(handleSystemChange);
      }
    };
  }, [theme, applyThemeToDOM]);

  const value = {
    theme,
    effectiveTheme,
    setTheme,
    saveTheme,
    isDark: effectiveTheme === 'dark',
    isLight: effectiveTheme === 'light'
  };

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

export default ThemeContext;
