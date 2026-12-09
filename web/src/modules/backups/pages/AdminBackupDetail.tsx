import { useParams } from 'react-router';
import { BackupDetailView } from '../components/BackupDetailView';

export default function AdminBackupDetail() {
  const { backupId } = useParams();
  return <BackupDetailView mode="admin" backupId={backupId} />;
}
