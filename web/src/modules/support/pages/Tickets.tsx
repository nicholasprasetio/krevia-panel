import { isCustomer, useMe } from '@/lib/auth';
import { useAccount, useAccountId } from '@/lib/modules';
import { TicketList } from '../components/TicketList';

export default function Tickets() {
  const me = useMe();
  const accountId = useAccountId();
  const { account } = useAccount();
  const customer = isCustomer(me);
  // Staff bypass the package feature; customers only link tickets when the package includes "support".
  const link = !customer || account?.features?.includes('support') ? accountId : undefined;
  // Customers see all their own tickets (also the ones without an account); staff only this account's tickets.
  const listUrl = customer ? '/api/support/tickets' : `/api/accounts/${accountId}/support/tickets`;
  return <TicketList area="hosting" accountId={accountId} linkAccountId={link} listUrl={listUrl} />;
}
