import type { Role } from '../db/schema.js';

const RANK: Record<Role, number> = { VIEWER: 0, SUPPORT: 1, MANAGER: 2, ADMIN: 3 };
export const atLeast = (role: Role, needed: Role) => RANK[role] >= RANK[needed];
