import { useParams } from 'react-router';
import { BackupDetailView } from '../components/BackupDetailView';

export default function BackupDetail() {
  const { backupId } = useParams();
  return <BackupDetailView mode="hosting" backupId={backupId} />;
}
