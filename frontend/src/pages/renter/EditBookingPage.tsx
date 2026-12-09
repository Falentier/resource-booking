import type { BookingInput } from '../../api';
import { BookingForm, type BookingFormProps } from '../../components/BookingForm';

export function EditBookingPage<T extends BookingInput>(props: Omit<BookingFormProps<T>, 'heading' | 'intro'>) {
  const intro = props.booking ? `Change the details for booking BK-${props.booking.id}.` : '';
  return <BookingForm {...props} heading="Edit booking" intro={intro} />;
}
