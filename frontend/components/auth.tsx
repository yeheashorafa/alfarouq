'use client';
import { createContext, useContext } from 'react';
import type { User } from '@/lib/types';
export const AuthCtx = createContext<{ user: User | null }>({ user: null });
export const useAuth = () => useContext(AuthCtx);
