/**
 * Lightweight feedback: a transient toast and a confirm dialog.
 *
 * A toast, not an alert, for "Copied" and "Saved": an acknowledgement should
 * not demand a tap to dismiss. A real dialog only where something is about to
 * be destroyed.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect } from 'react';
import { Alert, Platform, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';

import { radius, space, type, useTheme } from '@/constants/design';

type ToastTone = 'success' | 'info' | 'danger';

interface ToastState {
  message: string | null;
  tone: ToastTone;
  /** Bumped on every show so an identical message still restarts the timer. */
  nonce: number;
  show: (message: string, tone?: ToastTone) => void;
  hide: () => void;
}

const useToastStore = create<ToastState>((set, get) => ({
  message: null,
  tone: 'success',
  nonce: 0,
  show: (message, tone = 'success') => set({ message, tone, nonce: get().nonce + 1 }),
  hide: () => set({ message: null }),
}));

/** Callable from anywhere, including outside React (store actions). */
export function toast(message: string, tone: ToastTone = 'success'): void {
  useToastStore.getState().show(message, tone);
}

const TOAST_MS = 2_400;

/** Rendered once, at the root, above every screen. */
export function ToastHost() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { message, tone, nonce, hide } = useToastStore();

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(hide, TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, nonce, hide]);

  if (!message) return null;

  const color =
    tone === 'danger' ? theme.danger : tone === 'info' ? theme.info : theme.success;
  const icon =
    tone === 'danger' ? 'alert-circle' : tone === 'info' ? 'information-circle' : 'checkmark-circle';

  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: space.lg,
        right: space.lg,
        // Clears the tab bar on tab screens and the home indicator elsewhere.
        bottom: insets.bottom + 72,
        alignItems: 'center',
      }}>
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          maxWidth: 440,
          paddingVertical: space.md,
          paddingHorizontal: space.lg,
          borderRadius: radius.md,
          backgroundColor: theme.surfaceRaised,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          shadowColor: '#000',
          shadowOpacity: 0.18,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
          elevation: 6,
        }}>
        <Ionicons name={icon} size={18} color={color} />
        <Text style={[type.label, { color: theme.text, flexShrink: 1 }]}>{message}</Text>
      </View>
    </View>
  );
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
}

/**
 * Resolves true if the user confirmed.
 *
 * `Alert.alert` with buttons is a no-op on react-native-web — the callback
 * never fires — so a destructive action guarded only by it can never be
 * confirmed there. The browser's own dialog covers that platform.
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  if (Platform.OS === 'web') {
    const ask = (globalThis as { confirm?: (text: string) => boolean }).confirm;
    return Promise.resolve(ask ? ask(`${options.title}\n\n${options.message}`) : true);
  }

  return new Promise((resolve) => {
    Alert.alert(
      options.title,
      options.message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: options.confirmLabel,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
