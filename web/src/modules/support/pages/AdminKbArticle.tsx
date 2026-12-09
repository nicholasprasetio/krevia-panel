import { useParams } from 'react-router';
import { KbArticleView } from '../components/KbArticleView';

export default function AdminKbArticle() {
  const { slug = '' } = useParams();
  return <KbArticleView area="admin" slug={slug} />;
}
