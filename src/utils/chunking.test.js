import { describe, expect, test } from '@jest/globals';
import { MAX_CHUNK_CHARS } from '../config/constants';
import { splitTextIntoIndexedChunks } from './chunking';

describe('splitTextIntoIndexedChunks', () => {
  test('divide un texto largo respetando el límite máximo de caracteres por bloque', () => {
    const longText = 'Esta es una oración de prueba para validar el lector en voz alta. '.repeat(25);
    const chunks = splitTextIntoIndexedChunks(longText, 0, MAX_CHUNK_CHARS);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    }
  });
});
