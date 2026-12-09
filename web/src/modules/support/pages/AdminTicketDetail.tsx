import { useParams } from 'react-router';
import { TicketThread } from '../components/TicketThread';

export default function AdminTicketDetail() {
  const { ticketId = '' } = useParams();
  return <TicketThread area="admin" ticketId={ticketId} />;
}
