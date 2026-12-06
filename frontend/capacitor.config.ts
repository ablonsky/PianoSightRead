import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.ablonsky.pianosightread',
  appName: 'PianoSightRead',
  webDir: 'dist',
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#f4f1ea',
    preferredContentMode: 'mobile',
    scrollEnabled: false,
  },
};

export default config;
