import React, { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { OrganizerLoginView } from '../../components/auth/OrganizerLoginView';
import { useAuthStore } from '../../store/authStore';

export default function OrganizerLoginScreen() {
  const router = useRouter();
  const { isAuthenticated, user } = useAuthStore();

  const isOrganizerSignedIn =
    isAuthenticated &&
    (user?.role === 'ORGANISER' || user?.role === 'ADMIN');

  useEffect(() => {
    if (isOrganizerSignedIn) {
      router.replace('/organizer' as any);
    }
  }, [isOrganizerSignedIn, router]);

  return <OrganizerLoginView onSuccess={() => router.replace('/organizer' as any)} />;
}
