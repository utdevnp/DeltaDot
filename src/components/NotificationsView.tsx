import React, { useEffect, useState } from 'react';
import type { AppNotification, NotificationCategory } from '../../core/types.js';
import { notificationDuration, relativeNotificationDate } from '../notification-time.js';

interface Props {
  notifications: AppNotification[];
  unreadCount: number;
  onOpen: (notification: AppNotification) => void;
  onMarkAllRead: () => void;
  onBack: () => void;
}

const categoryLabels: Record<NotificationCategory, string> = {
  repositories: 'Repositories', prs: 'Pull requests', kubernetes: 'Kubernetes', mapping: 'Mapping',
};

export function NotificationsView({ notifications, unreadCount, onOpen, onMarkAllRead, onBack }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60000); return () => window.clearInterval(timer); }, []);
  return <section className="notifications-view" aria-label="Notification history">
    <header className="view-titlebar notifications-view-header">
      <span>Notifications</span>
      <span className="notifications-view-count">{notifications.length} total · {unreadCount} unread</span>
      <div className="notifications-view-spacer" />
      <button type="button" className="btn btn-ghost btn-sm" onClick={onMarkAllRead} disabled={unreadCount === 0}>Mark all read</button>
      <button type="button" className="back-btn" aria-label="Back" onClick={onBack}>←</button>
    </header>
    <div className="notifications-table-wrap overflow-x-auto">
      {notifications.length === 0 ? <div className="notification-empty">No notifications yet.</div> : <table className="table table-sm notifications-table">
        <thead><tr><th scope="col">Status</th><th scope="col">Category</th><th scope="col">Notification</th><th scope="col">Date</th><th scope="col">Duration</th></tr></thead>
        <tbody>{notifications.map((notification) => <tr key={notification.id} className={notification.readAt ? '' : 'is-unread'}>
          <td><span className={notification.readAt ? 'notifications-read' : 'notifications-unread'}>{notification.readAt ? 'Read' : 'Unread'}</span></td>
          <td>{categoryLabels[notification.category]}</td>
          <td><button type="button" className="notifications-table-link" onClick={() => onOpen(notification)}><strong>{notification.title}</strong><span>{notification.message}</span></button></td>
          <td><time dateTime={notification.createdAt} title={new Date(notification.createdAt).toLocaleString()}>{relativeNotificationDate(notification.createdAt, now)}</time></td>
          <td title={notification.requestedAt ? `Requested: ${new Date(notification.requestedAt).toLocaleString()} · Finished: ${new Date(notification.createdAt).toLocaleString()}` : 'Request time is unavailable'}>{notificationDuration(notification.requestedAt, notification.createdAt)}</td>
        </tr>)}</tbody>
      </table>}
    </div>
  </section>;
}
