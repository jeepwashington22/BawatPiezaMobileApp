import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { AppText as Text } from './app-text';
import { useTheme } from '../theme';

export type UiAlertButton = {
  text: string;
  onPress?: () => void;
  style?: 'default' | 'cancel' | 'destructive';
};

type UiAlertRequest = {
  title: string;
  message?: string;
  buttons: UiAlertButton[];
};

type ShowUiAlert = (
  title: string,
  message?: string,
  buttons?: UiAlertButton[],
) => void;

const UiAlertContext = createContext<ShowUiAlert | null>(null);

export function UiAlertProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<UiAlertRequest[]>([]);
  const showAlert = useCallback<ShowUiAlert>((title, message, buttons) => {
    setQueue((current) => [
      ...current,
      { title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }] },
    ]);
  }, []);
  const dismissAlert = useCallback(() => {
    setQueue((current) => current.slice(1));
  }, []);

  return (
    <UiAlertContext.Provider value={showAlert}>
      {children}
      <UiAlertModal
        alert={queue[0] ?? null}
        onDismiss={dismissAlert}
      />
    </UiAlertContext.Provider>
  );
}

export function useUiAlert(): ShowUiAlert {
  const showAlert = useContext(UiAlertContext);
  if (!showAlert) {
    throw new Error('useUiAlert must be used within UiAlertProvider.');
  }
  return showAlert;
}

function UiAlertModal({
  alert,
  onDismiss,
}: {
  alert: UiAlertRequest | null;
  onDismiss: () => void;
}) {
  const { colors: c, fonts: f } = useTheme();
  const horizontalButtons = (alert?.buttons.length ?? 0) <= 2;

  return (
    <Modal
      visible={alert !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onDismiss}
    >
      {alert && (
        <View style={styles.overlay}>
          <View
            style={[styles.card, { backgroundColor: c.surface, borderColor: c.line }]}
            accessibilityRole="alert"
            accessibilityViewIsModal
          >
            <View style={[styles.iconWrap, { backgroundColor: `${c.accent}18` }]}>
              <Ionicons name="information-circle-outline" size={30} color={c.accent} />
            </View>
            <Text style={[styles.title, { color: c.text, fontFamily: f.extrabold }]}>
              {alert.title}
            </Text>
            {alert.message ? (
              <Text style={[styles.message, { color: c.muted, fontFamily: f.regular }]}>
                {alert.message}
              </Text>
            ) : null}
            <View style={horizontalButtons ? styles.actions : styles.stackedActions}>
              {alert.buttons.map((button, index) => {
                const destructive = button.style === 'destructive';
                const cancel = button.style === 'cancel';
                return (
                  <Pressable
                    key={`${button.text}-${index}`}
                    onPress={() => {
                      onDismiss();
                      button.onPress?.();
                    }}
                    style={({ pressed }) => [
                      styles.button,
                      alert.buttons.length === 1 && styles.singleButton,
                      !horizontalButtons && styles.stackedButton,
                      cancel
                        ? [styles.secondaryButton, { borderColor: c.line }]
                        : { backgroundColor: destructive ? c.danger : c.accent },
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                  >
                    <Text
                      style={[
                        styles.buttonText,
                        {
                          color: cancel ? c.text : c.onAccent,
                          fontFamily: cancel ? f.semibold : f.bold,
                        },
                      ]}
                    >
                      {button.text}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.52)',
  },
  card: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    borderRadius: 22,
    borderWidth: 1,
    padding: 22,
    elevation: 12,
    shadowColor: '#000000',
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  iconWrap: {
    width: 58,
    height: 58,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: { fontSize: 18, textAlign: 'center' },
  message: { fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 8 },
  actions: { flexDirection: 'row', gap: 10, width: '100%', marginTop: 22 },
  stackedActions: { width: '100%', gap: 10, marginTop: 22 },
  button: {
    flex: 1,
    minHeight: 46,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  singleButton: { flex: 0, width: '100%' },
  stackedButton: { flex: 0, width: '100%' },
  secondaryButton: { backgroundColor: 'transparent', borderWidth: 1 },
  buttonText: { fontSize: 13 },
  pressed: { opacity: 0.75 },
});
