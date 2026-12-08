import { SessionView } from '@/features/session/SessionView';
import { SessionList } from '@/features/sessions/SessionList';
import { useRoute } from '@/lib/route';

export function App() {
  const route = useRoute();
  return route.session ? <SessionView key={route.session} id={route.session} /> : <SessionList />;
}
