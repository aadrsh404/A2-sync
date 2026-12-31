import { io } from 'socket.io-client';

const DEFAULT_SERVER_URL = import.meta.env.VITE_SERVER_URL || undefined;

export function createSyncSocket() {
  return io(DEFAULT_SERVER_URL, {
    transports: ['websocket', 'polling'],
    upgrade: true,
    rememberUpgrade: true,
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 20000,
  });
}
