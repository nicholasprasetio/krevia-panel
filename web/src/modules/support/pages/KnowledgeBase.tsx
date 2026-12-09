import { useAccountId } from '@/lib/modules';
import { KnowledgeBase } from '../components/KnowledgeBase';

export default function HostingKnowledgeBase() {
  return <KnowledgeBase area="hosting" accountId={useAccountId()} />;
}
