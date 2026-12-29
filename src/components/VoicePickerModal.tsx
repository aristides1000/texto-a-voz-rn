import React from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Palette } from '../constants/theme';
import type { SpeechVoiceOption } from '../types/app';

interface VoicePickerModalProps {
  visible: boolean;
  voices: SpeechVoiceOption[];
  selectedVoiceId: string;
  onSelect: (voiceIdentifier: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

export function VoicePickerModal({
  visible,
  voices,
  selectedVoiceId,
  onSelect,
  onRefresh,
  onClose,
}: VoicePickerModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={styles.backdropTouch} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>Seleccionar voz</Text>
              <Text style={styles.subtitle}>Voces disponibles (es / en)</Text>
            </View>
            <View style={styles.headerActions}>
              <Pressable
                onPress={onRefresh}
                style={({ pressed }) => [styles.refreshBtn, pressed && styles.pressed]}>
                <Text style={styles.refreshBtnText}>Actualizar</Text>
              </Pressable>
              <Pressable
                onPress={onClose}
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                <Text style={styles.closeBtnText}>✕</Text>
              </Pressable>
            </View>
          </View>

          {!voices.length ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                No se encontraron voces disponibles todavía. Pulsa Actualizar o verifica los ajustes TTS del dispositivo.
              </Text>
            </View>
          ) : (
            <FlatList
              data={voices}
              keyExtractor={(item, idx) => `${item.identifier || item.name}-${item.language}-${idx}`}
              style={styles.list}
              contentContainerStyle={styles.listContent}
              renderItem={({ item }) => {
                const isSelected =
                  item.identifier === selectedVoiceId || item.name === selectedVoiceId;
                const isEs = (item.language || '').toLowerCase().startsWith('es');
                return (
                  <Pressable
                    onPress={() => {
                      onSelect(item.identifier);
                      onClose();
                    }}
                    style={({ pressed }) => [
                      styles.voiceRow,
                      isSelected && styles.voiceRowSelected,
                      pressed && styles.pressed,
                    ]}>
                    <View style={styles.voiceInfo}>
                      <Text
                        numberOfLines={1}
                        style={[styles.voiceName, isSelected && styles.voiceNameSelected]}>
                        {item.name || item.identifier}
                      </Text>
                      <View style={styles.voiceMeta}>
                        <View style={[styles.langBadge, isEs && styles.langBadgeEs]}>
                          <Text style={[styles.langBadgeText, isEs && styles.langBadgeTextEs]}>
                            {item.language || 'default'}
                          </Text>
                        </View>
                        {item.quality ? (
                          <Text style={styles.qualityText}>{item.quality}</Text>
                        ) : null}
                      </View>
                    </View>
                    {isSelected ? <Text style={styles.checkMark}>✓</Text> : null}
                  </Pressable>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.78)',
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  sheet: {
    maxHeight: '72%',
    backgroundColor: Palette.slate900,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: Palette.slate700,
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: Palette.slate800,
    gap: 10,
  },
  title: {
    color: Palette.white,
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: Palette.slate400,
    fontSize: 12,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  refreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(99, 102, 241, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(99, 102, 241, 0.4)',
  },
  refreshBtnText: {
    color: Palette.indigo300,
    fontSize: 12,
    fontWeight: '600',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: {
    color: Palette.slate300,
    fontSize: 13,
    fontWeight: '700',
  },
  list: {
    maxHeight: 420,
  },
  listContent: {
    padding: 12,
    gap: 8,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate800,
    gap: 10,
  },
  voiceRowSelected: {
    backgroundColor: 'rgba(79, 70, 229, 0.2)',
    borderColor: Palette.indigo500,
  },
  voiceInfo: {
    flex: 1,
    gap: 4,
  },
  voiceName: {
    color: Palette.slate100,
    fontSize: 14,
    fontWeight: '600',
  },
  voiceNameSelected: {
    color: Palette.indigo300,
  },
  voiceMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  langBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  langBadgeEs: {
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderColor: 'rgba(16, 185, 129, 0.35)',
  },
  langBadgeText: {
    color: Palette.slate300,
    fontSize: 10,
    fontWeight: '700',
  },
  langBadgeTextEs: {
    color: Palette.emerald300,
  },
  qualityText: {
    color: Palette.slate400,
    fontSize: 11,
  },
  checkMark: {
    color: Palette.indigo300,
    fontSize: 18,
    fontWeight: '800',
  },
  emptyBox: {
    padding: 24,
    alignItems: 'center',
  },
  emptyText: {
    color: Palette.slate400,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  pressed: {
    opacity: 0.78,
  },
});
