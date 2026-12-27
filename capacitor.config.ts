import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.cca.companion',
  appName: '小钳子',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#F3F4F6',
  },
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
};

export default config;
