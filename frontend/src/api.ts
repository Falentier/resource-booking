export interface Interval {
  starts_at: string;
  ends_at: string;
}

export interface BookingInput extends Interval {
  resource_id: number;
  reason?: string | null;
}

export interface Booking extends BookingInput {
  id: number;
  resource_name?: string;
  status: 'requested' | 'confirmed' | 'cancelled' | 'completed' | 'expired' | 'rejected';
  approved: boolean;
  can_change: boolean;
}

export interface Resource {
  id: number;
  name: string;
  kind: string;
  opening_time: string;
  closing_time: string;
  maintenance?: boolean;
}

export interface Availability {
  resource_id: number;
  date: string;
  hours: Interval | null;
  busy: Interval[];
  available: Interval[];
}

export type Role = 'admin' | 'renter';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatProposal extends Interval {
  id: string;
  action: 'create' | 'edit' | 'cancel';
  resource_name: string;
  booking_id?: number;
}

export interface ChatReply {
  kind: 'reply' | 'clarify' | 'proposal';
  message: string;
  proposal?: ChatProposal;
  availability?: { date: string; resource_name: string; slots: BookingInput[] }[];
}

export interface AdminUser {
  username: string;
  role: Role;
}

export interface AdminUserDetails extends AdminUser {
  email: string | null;
  employee_id: string | null;
  phone: string | null;
  national_id_last4: string | null;
}

export interface RegistrationInput {
  employee_id: string;
  national_id: string;
  phone: string;
  email: string;
  password: string;
}

export interface RegistrationRequest {
  id: number;
  username?: string | null;
  employee_id: string | null;
  email: string;
  phone: string;
  national_id_last4: string;
  created_at: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface AdminBooking extends Omit<Booking, 'status'> {
  owner: string;
  status: Booking['status'] | 'returned';
  can_approve: boolean;
  can_reject: boolean;
}

export interface AdminAvailability extends Availability {
  maintenance?: boolean;
}

export interface McpStatus {
  transport: 'streamable-http';
  endpoint: string;
  tools: string[];
}

export class ApiError extends Error {
  constructor(public status: number, public code: string | undefined, message: string,
    public fieldErrors?: Record<string, string>) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...options, headers });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(0, undefined, 'Cannot reach the booking service. Check your connection.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    throw new ApiError(response.status, detail?.code,
      detail?.message ?? (typeof detail === 'string' ? detail : 'The booking service could not complete the request.'),
      detail?.field_errors);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function signIn(username: string, password: string) {
  return request<{ access_token: string; username: string; role: Role; email?: string }>('/auth/login', {
    method: 'POST', body: JSON.stringify({ username, password }),
  });
}

export function register(input: RegistrationInput) {
  return request<{ status: 'pending' }>('/auth/register', {
    method: 'POST', body: JSON.stringify(input),
  });
}

export function bookingApi(token: string, expire: () => void) {
  async function send<T>(path: string, options?: RequestInit) {
    try {
      return await request<T>(path, options, token);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 &&
        !(path === '/auth/password' && error.code === 'incorrect_current_password')) expire();
      throw error;
    }
  }

  return {
    changePassword: (current_password: string, new_password: string) =>
      send<void>('/auth/password', {
        method: 'POST', body: JSON.stringify({ current_password, new_password }),
      }),
    resources: () => send<Resource[]>('/resources'),
    mcpStatus: (signal: AbortSignal) => send<McpStatus>('/mcp/status', { signal }),
    bookings: (signal?: AbortSignal) => send<Booking[]>('/bookings', { signal }),
    availability: (resource: number, day: string, signal: AbortSignal) =>
      send<Availability>(`/resources/${resource}/availability?date=${day}`, { signal }),
    save: (input: BookingInput, bookingId?: number) =>
      send<Booking>(bookingId === undefined ? '/bookings' : `/bookings/${bookingId}`, {
        method: bookingId === undefined ? 'POST' : 'PATCH', body: JSON.stringify(input),
      }),
    cancel: (id: number) => send<Booking>(`/bookings/${id}/cancel`, { method: 'POST' }),
    chat: (messages: ChatMessage[], language: 'th' | 'en', signal?: AbortSignal) =>
      send<ChatReply>('/chat', { method: 'POST', body: JSON.stringify({ messages, language }), signal }),
    confirmChat: (id: string) =>
      send<Booking>('/chat/confirm', { method: 'POST', body: JSON.stringify({ proposal_id: id }) }),
    admin: {
      registrationRequests: (signal: AbortSignal) =>
        send<RegistrationRequest[]>('/admin/registration-requests', { signal }),
      approveRegistration: (id: number, username: string) =>
        send<RegistrationRequest>(`/admin/registration-requests/${id}/approve`, {
          method: 'POST', body: JSON.stringify({ username }),
        }),
      rejectRegistration: (id: number) =>
        send<RegistrationRequest>(`/admin/registration-requests/${id}/reject`, { method: 'POST' }),
      users: (query: string, signal: AbortSignal) => send<AdminUser[]>(`/admin/users?${new URLSearchParams({ q: query })}`, { signal }),
      userDetails: (username: string, signal: AbortSignal) =>
        send<AdminUserDetails>(`/admin/users/${encodeURIComponent(username)}`, { signal, cache: 'no-store' }),
      deleteUser: (username: string) =>
        send<void>(`/admin/users/${encodeURIComponent(username)}`, { method: 'DELETE' }),
      bookings: (query: string, owner: string, signal: AbortSignal, status?: 'requested') => {
        const id = /^BK-(\d+)$/i.exec(query)?.[1];
        const params = new URLSearchParams();
        if (query) params.set('q', id ?? query);
        if (owner) params.set('owner', owner);
        if (status) params.set('status', status);
        return send<AdminBooking[]>(`/admin/bookings?${params}`, { signal });
      },
      approve: (id: number) => send<AdminBooking>(`/admin/bookings/${id}/approve`, { method: 'POST' }),
      reject: (id: number) => send<AdminBooking>(`/admin/bookings/${id}/reject`, { method: 'POST' }),
      availability: (resource: number, day: string, signal: AbortSignal) =>
        send<AdminAvailability>(`/admin/resources/${resource}/availability?date=${day}`, { signal }),
      save: (input: BookingInput, id: number) => send<AdminBooking>(`/admin/bookings/${id}`, {
        method: 'PATCH', body: JSON.stringify(input),
      }),
      cancel: (id: number) => send<AdminBooking>(`/admin/bookings/${id}/cancel`, { method: 'POST' }),
      addEquipment: (name: string) => send<Resource>('/admin/resources', {
        method: 'POST', body: JSON.stringify({ name }),
      }),
      deleteEquipment: (id: number) => send<void>(`/admin/resources/${id}`, { method: 'DELETE' }),
    },
  };
}

export type BookingApi = ReturnType<typeof bookingApi>;
