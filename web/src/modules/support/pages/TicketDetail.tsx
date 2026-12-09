import { useParams } from 'react-router';
import { useAccountId } from '@/lib/modules';
import { TicketThread } from '../components/TicketThread';

export default function TicketDetail() {
  const accountId = useAccountId();
  const { ticketId = '' } = useParams();
  return <TicketThread area="hosting" accountId={accountId} ticketId={ticketId} />;
}
