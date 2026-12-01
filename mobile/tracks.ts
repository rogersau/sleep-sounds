import { Asset } from 'expo-asset';
import { decodeAudioData, type AudioBuffer } from 'react-native-audio-api';

import { SOUNDS } from '../dist/sound-library.js';
import type { Levels } from './mix';

export const sampleRate = 24_000;
type Layer = (typeof SOUNDS)[number]['id'];
const assets: Record<Layer, number> = {
  rain: require('./audio/rain.ogg'),
  pink: require('./audio/pink.ogg'),
  ocean: require('./audio/ocean.ogg'),
  fireplace: require('./audio/fireplace.ogg'),
  stream: require('./audio/stream.ogg'),
  brown: require('./audio/brown.ogg'),
  white: require('./audio/white.ogg'),
  airplane: require('./audio/airplane.ogg'),
  train: require('./audio/train.ogg'),
  'coffee-shop': require('./audio/coffee-shop.ogg'),
  thunder: require('./audio/thunder.ogg'),
  jungle: require('./audio/jungle.ogg'),
};
const buffers = new Map<Layer, Promise<AudioBuffer>>();

function loadLayer(layer: Layer) {
  const existing = buffers.get(layer);
  if (existing) return existing;

  const decoding = Asset.fromModule(assets[layer]).downloadAsync().then(({ localUri }) => {
    if (!localUri) throw new Error('Bundled audio file unavailable');
    return decodeAudioData(localUri, sampleRate);
  }).catch(error => {
    buffers.delete(layer);
    throw error;
  });
  buffers.set(layer, decoding);
  return decoding;
}

export function loadActiveLayers(volumes: Levels) {
  return Promise.all(SOUNDS.map(({id}, index) => volumes[index] > 0 ? loadLayer(id) : undefined));
}
