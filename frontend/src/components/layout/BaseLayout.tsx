import React, { useEffect, useState } from 'react';
import { Navbar } from './Navbar';
import { Sidebar } from './Sidebar';
import { ChatbotDrawer } from './ChatbotDrawer';
import { NotificationDrawer } from './NotificationDrawer';
import { useAuth } from '../../context/AuthContext';
import { Lock } from 'lucide-react';
import { useScrollRestore } from '../../utils/useScrollRestore';

interface BaseLayoutProps {
  children: React.ReactNode;
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  sectionTitle?: string;
}

export const BaseLayout: React.FC<BaseLayoutProps> = ({
  children,
  activeTab,
  onSelectTab,
  sectionTitle,
}) => {
  // A refresh brings the user back to the same spot on the page
  useScrollRestore();
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  // Below 1024px the sidebar is a drawer over the page, closed until the menu button opens it
  const desktopQuery = '(min-width: 1024px)';
  const [isDesktop, setIsDesktop] = useState(() => typeof window === 'undefined' || window.matchMedia(desktopQuery).matches);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false); // phone/tablet drawer
  // Desktop: the sidebar stays on the left and collapses to icons; remembered between visits
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && localStorage.getItem('sidebarCollapsed') === '1');
  const toggleCollapsed = () => setCollapsed((c) => {
    localStorage.setItem('sidebarCollapsed', c ? '0' : '1');
    return !c;
  });
  useEffect(() => {
    const mq = window.matchMedia(desktopQuery);
    const onChange = () => { setIsDesktop(mq.matches); setIsSidebarOpen(false); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const drawerOpen = !isDesktop && isSidebarOpen;
  // Escape closes the top-most pop-up, through its own Close / Cancel button so its normal close logic runs.
  // Pop-ups that handle Escape themselves call preventDefault, and are left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setTimeout(() => {
        if (e.defaultPrevented) return;
        const overlays = [...document.querySelectorAll<HTMLElement>('div.fixed.inset-0')].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !el.closest('aside') && el.querySelector('button');
        });
        const top = overlays[overlays.length - 1];
        if (!top) return;
        const close = top.querySelector<HTMLButtonElement>('button[aria-label="Close"], button[aria-label^="Close "], button[aria-label="Close preview"]')
          || [...top.querySelectorAll<HTMLButtonElement>('button')].find((b) => /^(cancel|close)$/i.test((b.innerText || '').trim()));
        close?.click();
      }, 0);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsSidebarOpen(false); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [drawerOpen]);
  const selectTab = (id: string) => {
    onSelectTab(id);
    if (!isDesktop) setIsSidebarOpen(false);
  };
  const { user } = useAuth();
  // Auditors are read-only everywhere (the API refuses any change they attempt)
  const isReadOnly = user?.role === 'AUDITORS';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans">
      <Navbar
        onOpenNotifications={() => setIsNotificationsOpen(true)}
        currentSectionTitle={sectionTitle}
        isSidebarOpen={isDesktop ? !collapsed : isSidebarOpen}
        onToggleSidebar={() => (isDesktop ? toggleCollapsed() : setIsSidebarOpen(!isSidebarOpen))}
        onOpenProfile={() => selectTab('profile')}
      />

      <div className="flex-1 flex min-h-[calc(100vh-4rem)]">
        {drawerOpen && (
          <div className="fixed inset-0 top-16 z-[46] bg-slate-900/50 lg:hidden" onClick={() => setIsSidebarOpen(false)} aria-hidden="true" />
        )}

        {/* Desktop: on the left, collapsible. Phones and tablets: a drawer from the right. */}
        <Sidebar activeTab={activeTab} onSelectTab={selectTab} isOpen={isDesktop || isSidebarOpen} isDrawer={!isDesktop}
          collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />

        <main className="flex-1 min-w-0 p-3 sm:p-6 lg:p-8">
          <div className="max-w-[1440px] mx-auto">
            {isReadOnly && (
              <div role="note" className="mb-4 p-4 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                Auditor access is read-only. You can view records but not create, change, approve or delete anything.
              </div>
            )}
            {children}
          </div>
        </main>

      </div>

      <ChatbotDrawer isOpen={isChatOpen} onToggle={() => setIsChatOpen(!isChatOpen)} onClose={() => setIsChatOpen(false)} />
      <NotificationDrawer isOpen={isNotificationsOpen} onClose={() => setIsNotificationsOpen(false)} />
    </div>
  );
};
