import { useParams } from 'react-router';
import { useAccountId } from '@/lib/modules';
import { KbArticleView } from '../components/KbArticleView';

export default function KbArticle() {
  const { slug = '' } = useParams();
  return <KbArticleView area="hosting" accountId={useAccountId()} slug={slug} />;
}
