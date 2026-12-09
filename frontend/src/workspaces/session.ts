import type { Role } from '../api';

export type Session = { token: string; username: string; role: Role; email?: string };
