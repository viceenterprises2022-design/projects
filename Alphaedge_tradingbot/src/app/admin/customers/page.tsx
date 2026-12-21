import { redirect } from 'next/navigation';

// Onboarding and the fee book moved to the /withdraw desk.
export default function CustomersPage() {
  redirect('/withdraw');
}
