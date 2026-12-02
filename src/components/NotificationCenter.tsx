import React, { useEffect, useRef, useState } from 'react';
import type { AppNotification } from '../../core/types.js';
import { notificationDuration, relativeNotificationDate } from '../notification-time.js';

interface Props {
  notifications: AppNotification[];
  unreadCount: number;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onOpen: (notification: AppNotification) => void;
  onSeeAll: () => void;
}

export function NotificationCenter({ notifications, unreadCount, onMarkRead, onMarkAllRead, onOpen, onSeeAll }: Props) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', keydown);
    return () => { window.clearInterval(timer); document.removeEventListener('mousedown', close); window.removeEventListener('keydown', keydown); };
  }, [open]);

  return <div className="notification-center dropdown dropdown-end" ref={root}>
    <button type="button" className="btn btn-ghost btn-sm notification-bell" aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((value) => !value)} title="Notifications">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>
      {unreadCount > 0 && <span className="badge badge-error badge-xs notification-unread-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
    </button>
    {open && <>
      <button type="button" className="notification-dismiss" aria-label="Close notifications" onClick={() => setOpen(false)} />
      <section className="notification-panel dropdown-content" role="dialog" aria-label="Notifications">
        <header className="notification-panel-header"><div><strong>Notifications</strong><span>{unreadCount ? `${unreadCount} unread` : 'All caught up'}</span></div><div>{unreadCount > 0 && <button type="button" onClick={onMarkAllRead}>Mark all read</button>}<button type="button" className="notification-close" aria-label="Close notifications" onClick={() => setOpen(false)}>×</button></div></header>
        <div className="notification-list">
          {notifications.length === 0 ? <div className="notification-empty">No notifications yet.</div> : notifications.slice(0, 8).map((notification) => <button type="button" key={notification.id} title={`${notification.title}\n${notification.message}`} className={`notification-item${notification.readAt ? '' : ' is-unread'}`} onClick={() => { setOpen(false); onMarkRead(notification.id); onOpen(notification); }}>
            <span className={`notification-category-dot category-${notification.category}`} />
            <span className="notification-item-copy"><strong>{notification.title}</strong><span>{notification.message}</span><span className="notification-item-meta"><time dateTime={notification.createdAt} title={new Date(notification.createdAt).toLocaleString()}>{relativeNotificationDate(notification.createdAt, now)}</time><span aria-hidden="true"> · </span><span title={notification.requestedAt ? `Requested: ${new Date(notification.requestedAt).toLocaleString()} · Finished: ${new Date(notification.createdAt).toLocaleString()}` : 'Request time is unavailable'}>Duration: {notificationDuration(notification.requestedAt, notification.createdAt)}</span></span></span>
            {!notification.readAt && <span className="notification-unread-dot" aria-label="Unread" />}
          </button>)}
        </div>
        <footer className="notification-panel-footer"><button type="button" onClick={() => { setOpen(false); onSeeAll(); }}>See all notifications</button></footer>
      </section>
    </>}
  </div>;
}
