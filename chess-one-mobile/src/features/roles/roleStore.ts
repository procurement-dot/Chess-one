import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { BackendRole } from '../../types/auth.types';
import { toAppRole } from '../../utils/role.utils';

export type UserRole = 'Student' | 'Coach' | 'School' | 'Organizer' | 'Organiser';

export const ALLOWED_ROLES: UserRole[] = ['Student', 'Coach', 'School', 'Organizer'];

const ROLE_STORAGE_KEY = 'chess_one_role';

function getInitialRole(): UserRole {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const saved = window.localStorage.getItem(ROLE_STORAGE_KEY);
      if (saved && (ALLOWED_ROLES.includes(saved as UserRole) || saved === 'Organiser')) {
        return saved === 'Organiser' ? 'Organizer' : (saved as UserRole);
      }
      const savedUser = window.localStorage.getItem('chess_one_user');
      if (savedUser) {
        const parsed = JSON.parse(savedUser);
        if (parsed?.role) {
          return toAppRole(parsed.role);
        }
      }
    } catch {}
  }
  return 'Student';
}

class RoleStore {
  private role: UserRole = getInitialRole();
  private serverRole: BackendRole | null = null;
  private listeners: Set<() => void> = new Set();
  private isLoaded: boolean = false;

  constructor() {
    this.loadRole();
  }

  private async loadRole() {
    if (typeof window === 'undefined') {
      this.isLoaded = true;
      return;
    }
    try {
      // If server role was already synced, server role wins
      if (this.serverRole) {
        this.role = toAppRole(this.serverRole);
        return;
      }

      // Check if user is present in stored user record; server role wins
      let storedRole: BackendRole | null = null;
      try {
        const savedUser =
          (await AsyncStorage.getItem('chess_one_user')) ||
          (await AsyncStorage.getItem('@chessone_user'));
        if (savedUser) {
          const parsed = JSON.parse(savedUser);
          if (parsed?.role) {
            storedRole = parsed.role;
          }
        }
      } catch {}

      if (storedRole) {
        this.serverRole = storedRole;
        this.role = toAppRole(storedRole);
        return;
      }

      const savedRole = await AsyncStorage.getItem(ROLE_STORAGE_KEY);
      if (savedRole && ALLOWED_ROLES.includes(savedRole as UserRole)) {
        this.role = savedRole as UserRole;
      } else {
        if (!this.role) {
          this.role = 'Student';
        }
      }
    } catch (e) {
      console.warn('Failed to load role:', e);
      if (!this.role) {
        this.role = 'Student';
      }
    } finally {
      this.isLoaded = true;
      this.notify();
    }
  }

  getRole(): UserRole {
    // When a user server role is present, the server role wins
    if (this.serverRole) {
      return toAppRole(this.serverRole);
    }
    // Normalise Organiser -> Organizer for consistency
    if (this.role === 'Organiser') return 'Organizer';
    return this.role;
  }

  getIsLoaded() {
    return this.isLoaded;
  }

  async setRole(newRole: UserRole) {
    // When a user server role is present, saved role must NOT override server role
    if (this.serverRole) {
      this.role = toAppRole(this.serverRole);
      return;
    }

    const normalised = newRole === 'Organiser' ? 'Organizer' : newRole;
    if (!ALLOWED_ROLES.includes(normalised)) {
      this.role = 'Student';
    } else {
      this.role = normalised;
    }
    this.notify();

    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(ROLE_STORAGE_KEY, this.role);
      } catch {}
    }

    try {
      await AsyncStorage.setItem(ROLE_STORAGE_KEY, this.role);
    } catch (e) {
      console.warn('Failed to save role:', e);
    }
  }

  syncFromServer(role: BackendRole) {
    if (!role) return;
    this.serverRole = role;
    this.role = toAppRole(role);
    this.notify();
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(ROLE_STORAGE_KEY, this.role);
      } catch {}
    }
    AsyncStorage.setItem(ROLE_STORAGE_KEY, this.role).catch(() => {});
  }

  clearServerRole() {
    this.serverRole = null;
    this.role = 'Student';
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(ROLE_STORAGE_KEY);
      } catch {}
    }
    AsyncStorage.removeItem(ROLE_STORAGE_KEY).catch(() => {});
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    this.listeners.forEach((l) => l());
  }
}

export const roleStore = new RoleStore();

export function useRoleStore(): UserRole {
  return useSyncExternalStore(
    (callback) => roleStore.subscribe(callback),
    () => roleStore.getRole(),
    () => roleStore.getRole()
  );
}
