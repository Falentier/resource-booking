import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, type Booking, type BookingApi, type BookingInput, type ChatReply } from '../../api';
import './booking-chat.css';

type ChatApi = Pick<BookingApi, 'chat' | 'confirmChat'>;
type Message = Parameters<ChatApi['chat']>[0][number];
type Language = Parameters<ChatApi['chat']>[1];
type Proposal = NonNullable<Awaited<ReturnType<ChatApi['chat']>>['proposal']>;
type PendingMessage = { content: string; language: Language };
const messageLimit = 2000;

const copy = {
  en: {
    title: 'Booking Chat', intro: 'Ask the booking assistant about resources and available times.',
    language: 'Language', useForm: 'Use booking form', conversation: 'Conversation',
    you: 'You', assistant: 'Booking assistant', message: 'Message', send: 'Send',
    example: 'Tell me which resource, date, and time you’d like to request.', placeholder: 'Type a message…',
    waiting: 'Waiting for a reply…', retry: 'Retry message',
    draft: 'Review booking request', change: 'Review booking change', cancellation: 'Review cancellation',
    resource: 'Resource', booking: 'Booking',
    awaiting: 'The slot stays available until an admin approves your request.',
    cancelPrompt: 'Review the booking details before cancelling.',
    keyboard: 'Enter to send · Shift+Enter to add a line', viewBookings: 'View My Bookings', requested: 'Requested',
    start: 'Starts', end: 'Ends', timezone: 'Bangkok time (UTC+7)',
    noSlots: 'No bookable times',
    action: { create: 'Send request', edit: 'Send request', cancel: 'Confirm cancellation' },
    sent: 'Booking request sent', updated: 'Booking updated', cancelled: 'Booking cancelled',
    submitting: 'Sending request…', cancelling: 'Cancelling…',
    chatUnavailable: 'Chat is temporarily unavailable. Retry your message or use the booking form.',
    chatConflict: 'The booking could not be prepared. Try a different request or use the booking form.',
    chatError: 'Could not get a reply. Retry your message or use the booking form.',
    confirmConflict: 'This draft is no longer valid. Send a new message to get an updated draft.',
    confirmUnavailable: 'Confirmation is temporarily unavailable. Your draft is still here. Try confirming again.',
    confirmError: 'Could not verify the result. Check My Bookings, or try confirming again.',
  },
  th: {
    title: 'แชตจองทรัพยากร', intro: 'จอง เปลี่ยนแปลง หรือยกเลิกการจองด้วยภาษาไทยหรืออังกฤษ',
    language: 'ภาษา', useForm: 'ใช้แบบฟอร์มจอง', conversation: 'บทสนทนา',
    you: 'คุณ', assistant: 'ผู้ช่วยจอง', message: 'ข้อความ', send: 'ส่ง',
    example: 'บอกทรัพยากร วันที่ และเวลาที่คุณต้องการจอง', placeholder: 'พิมพ์ข้อความ…',
    waiting: 'กำลังรอคำตอบ…', retry: 'ส่งข้อความอีกครั้ง',
    draft: 'ตรวจสอบคำขอจอง', change: 'ตรวจสอบการเปลี่ยนแปลงการจอง', cancellation: 'ตรวจสอบการยกเลิก',
    resource: 'ทรัพยากร', booking: 'การจอง',
    awaiting: 'ช่วงเวลานี้ยังว่างจนกว่าผู้ดูแลจะอนุมัติคำขอของคุณ',
    cancelPrompt: 'ตรวจสอบรายละเอียดการจองก่อนยกเลิก',
    keyboard: 'กด Enter เพื่อส่ง · กด Shift+Enter เพื่อขึ้นบรรทัดใหม่', viewBookings: 'ดูการจองของฉัน', requested: 'รออนุมัติ',
    start: 'เวลาเริ่ม', end: 'เวลาสิ้นสุด', timezone: 'เวลากรุงเทพฯ (UTC+7)',
    noSlots: 'ไม่มีช่วงเวลาที่จองได้',
    action: { create: 'ส่งคำขอ', edit: 'ส่งคำขอ', cancel: 'ยืนยันการยกเลิก' },
    sent: 'ส่งคำขอจองแล้ว', updated: 'อัปเดตการจองแล้ว', cancelled: 'ยกเลิกการจองแล้ว',
    submitting: 'กำลังส่งคำขอ…', cancelling: 'กำลังยกเลิก…',
    chatUnavailable: 'แชตไม่พร้อมใช้งานชั่วคราว ลองส่งอีกครั้งหรือใช้แบบฟอร์มจอง',
    chatConflict: 'ไม่สามารถจัดทำร่างการจองได้ ลองส่งคำขอใหม่หรือใช้แบบฟอร์มจอง',
    chatError: 'ไม่สามารถรับคำตอบได้ ลองส่งอีกครั้งหรือใช้แบบฟอร์มจอง',
    confirmConflict: 'ร่างนี้ใช้ไม่ได้แล้ว ส่งข้อความใหม่เพื่อขอร่างล่าสุด',
    confirmUnavailable: 'ระบบยืนยันไม่พร้อมใช้งานชั่วคราว ร่างยังอยู่ คุณสามารถลองยืนยันอีกครั้งได้',
    confirmError: 'ไม่สามารถตรวจสอบผลการยืนยันได้ โปรดดูรายการจองของคุณหรือลองยืนยันอีกครั้ง',
  },
};

type ChatError = 'chatUnavailable' | 'chatConflict' | 'chatError'
  | 'confirmConflict' | 'confirmUnavailable' | 'confirmError';

function detectLanguage(value: string): Language | undefined {
  if (/\p{Script=Thai}/u.test(value)) return 'th';
  if (/[a-z]/i.test(value)) return 'en';
}

function bangkokLabel(value: string, language: Language) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(language === 'th' ? 'th-TH' : 'en-GB', {
    timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
  }).format(date);
}

const timeLabel = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function BookingChatPage({ api, onSaved, onUseForm, onViewBookings, onChooseSlot }: {
  api: ChatApi;
  onSaved: (booking: Booking) => void;
  onUseForm: () => void;
  onViewBookings: () => void;
  onChooseSlot: (slot: BookingInput) => void;
}) {
  const id = useId();
  const [language, setLanguage] = useState<Language>('en');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [unsent, setUnsent] = useState<PendingMessage>();
  const [proposal, setProposal] = useState<Proposal>();
  const [availability, setAvailability] = useState<ChatReply['availability']>();
  const [busy, setBusy] = useState<'send' | 'confirm'>();
  const [error, setError] = useState<ChatError>();
  const [result, setResult] = useState<{ booking: Booking; resource: string }>();
  const request = useRef<AbortController | null>(null);
  const confirming = useRef(false);
  const composing = useRef(false);
  const history = useRef<HTMLDivElement>(null);
  const t = copy[language];
  const visible: Message[] = unsent ? [...messages, { role: 'user', content: unsent.content }] : messages;

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    const element = history.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [busy, error, messages, result, unsent]);

  async function send(next: PendingMessage) {
    if (request.current || confirming.current) return;
    const controller = new AbortController();
    request.current = controller;
    setUnsent(next);
    setProposal(undefined);
    setAvailability(undefined);
    setError(undefined);
    setResult(undefined);
    setBusy('send');
    const history: Message[] = [...messages, { role: 'user', content: next.content }];
    try {
      // Keep the visible transcript while fitting the API's message count and length limits.
      const context = history.slice(-15).flatMap(({ role, content }) => {
        const excerpt = Array.from(content.trim()).slice(0, messageLimit).join('');
        return excerpt ? [{ role, content: excerpt }] : [];
      });
      const response = await api.chat(context, next.language, controller.signal);
      if (controller.signal.aborted) return;
      setMessages([...history, { role: 'assistant', content: response.message }]);
      setUnsent(undefined);
      if (response.kind === 'proposal') setProposal(response.proposal);
      setAvailability(response.availability);
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = err instanceof ApiError ? err.status : undefined;
      setError(status === 503 ? 'chatUnavailable' : status === 409 ? 'chatConflict' : 'chatError');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(undefined);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || request.current || confirming.current || composing.current) return;
    setInput('');
    void send({ content, language });
  }

  async function confirm() {
    if (!proposal || confirming.current || request.current) return;
    confirming.current = true;
    setBusy('confirm');
    setError(undefined);
    let booking: Booking;
    try {
      booking = await api.confirmChat(proposal.id);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      if (status === 409 || status === 404 || status === 410) {
        setProposal(undefined);
        setError('confirmConflict');
      } else {
        setError(status === 503 ? 'confirmUnavailable' : 'confirmError');
      }
      return;
    } finally {
      confirming.current = false;
      setBusy(undefined);
    }
    setProposal(undefined);
    setResult({ booking, resource: booking.resource_name ?? proposal.resource_name });
    onSaved(booking);
  }

  return (
    <section className="booking-chat" lang={language} aria-labelledby={`${id}-title`}>
      <header className="booking-chat-heading">
        <div>
          <h1 id={`${id}-title`}>{t.title}</h1>
          <p>{t.intro}</p>
        </div>
        <div className="booking-chat-tools">
          <select aria-label={t.language} value={language} onChange={(event) => {
            setLanguage(event.target.value === 'th' ? 'th' : 'en');
          }}>
            <option value="en" lang="en">English</option>
            <option value="th" lang="th">ไทย</option>
          </select>
          <button type="button" disabled={busy === 'confirm'} onClick={onUseForm}>{t.useForm}</button>
        </div>
      </header>

      <div className="card booking-chat-card">
        <div className="booking-chat-body" ref={history} role="region" aria-labelledby={`${id}-assistant`} tabIndex={0}>
          <div>
            <h2 className="booking-chat-assistant" id={`${id}-assistant`}>{t.assistant}</h2>
            <div className="booking-chat-log" role="log" aria-label={t.conversation}>
              {visible.length === 0 && <div className="booking-chat-message" data-role="assistant">
                <strong>{t.assistant}</strong><p>{t.example}</p>
              </div>}
              {visible.map((message, index) => (
                <div className="booking-chat-message" data-role={message.role} key={index}>
                  <strong>{message.role === 'user' ? t.you : t.assistant}</strong>
                  <p lang={detectLanguage(message.content)}>{message.content}</p>
                </div>
              ))}
            </div>
            <div className="booking-chat-status" role="status">
              {busy === 'send' && <p>{t.waiting}</p>}
              {busy === 'confirm' && <p>{proposal?.action === 'cancel' ? t.cancelling : t.submitting}</p>}
              {result && <div className={`booking-chat-receipt ${result.booking.status}`}>
                <div className="booking-chat-receipt-heading">
                  <h2>{result.booking.status === 'requested' ? t.sent : result.booking.status === 'cancelled' ? t.cancelled : t.updated}</h2>
                  {result.booking.status === 'requested' && <span className="badge requested">{t.requested}</span>}
                </div>
                <p>{result.resource} · {bangkokLabel(result.booking.starts_at, language)}–{timeLabel.format(new Date(result.booking.ends_at))} ICT (UTC+7) · BK-{result.booking.id}</p>
                {result.booking.status === 'requested' && <p>{t.awaiting}</p>}
                <button type="button" onClick={onViewBookings}>{t.viewBookings}</button>
              </div>}
            </div>
          </div>
          {error && <p className="error" role="alert">{t[error]}</p>}
          {unsent && !busy && <button type="button" className="booking-chat-retry" onClick={() => {
            void send(unsent);
          }}>{t.retry}</button>}

          {availability?.map(({ date, resource_name, slots }) => (
            <section className="booking-chat-draft" key={`${date}-${resource_name}`}>
              <h2>{resource_name} · {date}</h2>
              {slots.length === 0 ? <p>{t.noSlots}</p> : (
                <div className="booking-chat-slots">
                  {slots.map((slot) => (
                    <button key={slot.starts_at} type="button" onClick={() => onChooseSlot(slot)}>
                      {timeLabel.format(new Date(slot.starts_at))}–{timeLabel.format(new Date(slot.ends_at))}
                    </button>
                  ))}
                </div>
              )}
            </section>
          ))}

          {proposal && (
            <section className="booking-chat-draft" aria-labelledby={`${id}-draft`}>
              <h2 id={`${id}-draft`}>{proposal.action === 'cancel' ? t.cancellation : proposal.action === 'edit' ? t.change : t.draft}</h2>
              <p role="status">{proposal.action === 'cancel' ? t.cancelPrompt : t.awaiting}</p>
              <p>{t.timezone}</p>
              <dl>
                <div><dt>{t.resource}</dt><dd>{proposal.resource_name}</dd></div>
                {proposal.booking_id !== undefined && <div><dt>{t.booking}</dt><dd>BK-{proposal.booking_id}</dd></div>}
                <div><dt>{t.start}</dt><dd>{bangkokLabel(proposal.starts_at, language)}</dd></div>
                <div><dt>{t.end}</dt><dd>{bangkokLabel(proposal.ends_at, language)}</dd></div>
              </dl>
              <button type="button" className="primary" disabled={!!busy} onClick={confirm}>
                {t.action[proposal.action]}
              </button>
            </section>
          )}
        </div>

        <form className="booking-chat-composer" onSubmit={submit}>
          <label htmlFor={`${id}-message`}>{t.message}</label>
          <textarea id={`${id}-message`} aria-describedby={`${id}-keyboard`} rows={2} placeholder={t.placeholder}
            maxLength={messageLimit} value={input}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || composing.current ||
                  event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat) event.currentTarget.form?.requestSubmit();
            }}
            onChange={(event) => {
            const value = event.target.value;
            setInput(value);
            const detected = detectLanguage(value);
            if (detected) setLanguage(detected);
          }} />
          <button type="submit" className={input.trim() ? 'primary' : undefined} disabled={!!busy || !input.trim()}>{t.send}</button>
          <p id={`${id}-keyboard`} className="booking-chat-keyboard">{t.keyboard}</p>
        </form>
      </div>
    </section>
  );
}
