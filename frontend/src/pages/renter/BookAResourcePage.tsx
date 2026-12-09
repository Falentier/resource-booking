import type { BookingInput } from '../../api';
import { BookingForm, type BookingFormProps } from '../../components/BookingForm';

export function BookAResourcePage<T extends BookingInput>(props: Omit<BookingFormProps<T>, 'heading' | 'intro'>) {
  return <BookingForm {...props} heading="Book a resource" intro="Choose a resource, date, and time slot." />;
}
