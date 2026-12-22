import { useState } from 'react';

export function useUserIdentity() {
  const [name, setName] = useState(() => {
    if (typeof window === 'undefined') return '';
    const savedName = window.localStorage.getItem('fluxdrop-username');
    if (savedName) return savedName;

    const number = Math.floor(1000 + Math.random() * 9000);
    const type = /Mobi|Android/i.test(window.navigator.userAgent) ? 'Mobile' : 'Desktop';
    const newName = `FluxDrop-${number} (${type})`;
    window.localStorage.setItem('fluxdrop-username', newName);
    return newName;
  });
  const [isClient] = useState(() => typeof window !== 'undefined');

  const updateName = (newName: string) => {
    setName(newName);
    localStorage.setItem('fluxdrop-username', newName);
  };

  return { name, updateName, isClient };
}
