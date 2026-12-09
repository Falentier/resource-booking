import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type Resource } from '../../api';

export function AddDeleteEquipmentPage({ equipment, submit, onCreated, deleteEquipment, onDeleted, onBack, onAvailability }: {
  equipment: Resource[];
  submit: (name: string) => Promise<Resource>;
  onCreated: (resource: Resource) => void;
  deleteEquipment: (id: number) => Promise<void>;
  onDeleted: (id: number) => void;
  onBack: () => void;
  onAvailability: (resource: Resource) => void;
}) {
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; field?: boolean }>();
  const [created, setCreated] = useState<Resource>();
  const [target, setTarget] = useState<Resource>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteNotice, setDeleteNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const equipmentHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (created) result.current?.focus();
    if (error?.field) input.current?.focus();
  }, [created, error]);

  useEffect(() => {
    if (target && !dialog.current?.open) dialog.current?.showModal();
  }, [target]);

  function closeDelete() {
    dialog.current?.close();
    setTarget(undefined);
  }

  async function confirmDelete() {
    if (!target || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteEquipment(target.id);
      onDeleted(target.id);
      if (created?.id === target.id) {
        setCreated(undefined);
        setName('');
      }
      setDeleteNotice(`${target.name} was deleted.`);
      closeDelete();
      equipmentHeading.current?.focus();
    } catch (err) {
      setDeleteError(err instanceof ApiError && err.status === 409 && err.code === 'equipment_in_use'
        ? 'This equipment cannot be deleted while it has an ongoing or upcoming booking.'
        : (err as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const clean = name.trim();
    if (!clean) {
      setError({ message: 'Enter an equipment name.', field: true });
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const resource = await submit(clean);
      onCreated(resource);
      setCreated(resource);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'duplicate_resource'
        ? { message: 'That name is already in use. Choose a different name.', field: true }
        : { message: (err as Error).message });
    } finally {
      setPending(false);
    }
  }

  return <>
    <h1>Add &amp; Delete Equipment</h1>
    <p className="intro">Add a resource renters can book.</p>
    {created ? <>
      <div className="notice admin-notice equipment-notice" ref={result} role="status" tabIndex={-1}>
        <strong>Equipment added</strong>
        <span>{created.name} is ready to book on weekdays.</span>
      </div>
      <section className="card admin-card admin-narrow" aria-label="Equipment created">
        <h2>{created.name}</h2>
        <p className="admin-subheading">
          Equipment · Weekdays {created.opening_time.slice(0, 5)}–{created.closing_time.slice(0, 5)}
        </p>
        <div className="actions">
          <button className="primary" onClick={() => { setCreated(undefined); setName(''); }}>Add another item</button>
          <button onClick={() => onAvailability(created)}>View availability</button>
        </div>
      </section>
    </> : <form className="card admin-card admin-narrow equipment-form" onSubmit={save} noValidate>
      <div className="equipment-name-field">
        <label>Equipment name
          <input ref={input} required value={name} placeholder="e.g. Portable Speaker" readOnly={pending}
            aria-invalid={error?.field || undefined} aria-describedby={error?.field ? 'equipment-name-error' : undefined}
            onChange={(event) => { setName(event.target.value); setError(undefined); }} />
        </label>
        {error?.field && <p className="equipment-field-error" role="alert" id="equipment-name-error">{error.message}</p>}
      </div>
      <dl className="equipment-defaults">
        <div><dt>Kind</dt><dd>Equipment</dd></div>
        <div><dt>Default hours</dt><dd>Weekdays 09:00–18:00</dd></div>
      </dl>
      {error && !error.field && <p className="error" role="alert">{error.message}</p>}
      <div className="actions">
        <button className="primary" disabled={pending}>{pending ? 'Adding equipment…' : 'Add equipment'}</button>
        <button type="button" disabled={pending} onClick={onBack}>Back to bookings</button>
      </div>
    </form>}
    <section className="card admin-narrow equipment-catalog" aria-labelledby="equipment-catalog-heading">
      <h2 id="equipment-catalog-heading" ref={equipmentHeading} tabIndex={-1}>Active equipment</h2>
      {deleteNotice && <p className="notice" role="status">{deleteNotice}</p>}
      {equipment.length ? <ul className="equipment-list">
        {equipment.map((item) => <li key={item.id}>
          <span>{item.name}</span>
          <button aria-label={`Delete ${item.name}`} disabled={pending} onClick={() => {
            setDeleteError('');
            setDeleteNotice('');
            setTarget(item);
          }}>Delete</button>
        </li>)}
      </ul> : <p>No active equipment.</p>}
    </section>
    <dialog ref={dialog} aria-labelledby="delete-equipment-title" onCancel={(event) => {
      event.preventDefault();
      if (!deleting) closeDelete();
    }}>
      {target && <>
        <h2 id="delete-equipment-title">Delete this equipment?</h2>
        <p>{target.name}</p>
        <p>Renters will no longer be able to book this item.</p>
        {deleteError && <p className="error" role="alert">{deleteError}</p>}
        <div className="actions">
          <button autoFocus disabled={deleting} onClick={closeDelete}>Keep equipment</button>
          <button className="primary" disabled={deleting} onClick={confirmDelete}>
            {deleting ? 'Deleting…' : 'Confirm deletion'}
          </button>
        </div>
      </>}
    </dialog>
  </>;
}
