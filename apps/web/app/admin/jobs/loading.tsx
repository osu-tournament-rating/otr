import {
  AdminJobsFrame,
  ActivitySkeleton,
  QueuesPanelSkeleton,
} from './AdminJobsFrame';

export default function AdminJobsLoading() {
  return (
    <AdminJobsFrame>
      <ActivitySkeleton />
      <QueuesPanelSkeleton />
    </AdminJobsFrame>
  );
}
