import { DarkTheme, Tabs, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Text } from 'react-native';

import { Palette } from '@/constants/theme';
import { ReaderProvider } from '@/context/ReaderContext';

SplashScreen.preventAutoHideAsync();

const AppDarkTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Palette.indigo400,
    background: Palette.slate950,
    card: Palette.slate950,
    text: Palette.slate100,
    border: Palette.slate800,
    notification: Palette.amber400,
  },
};

export default function TabLayout() {
  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);

  return (
    <ThemeProvider value={AppDarkTheme}>
      <ReaderProvider>
        <StatusBar style="light" />
        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: Palette.indigo300,
            tabBarInactiveTintColor: Palette.slate400,
            tabBarStyle: {
              backgroundColor: Palette.slate950,
              borderTopColor: Palette.slate800,
              borderTopWidth: 1,
            },
            tabBarLabelStyle: {
              fontSize: 12,
              fontWeight: '600',
            },
          }}>
          <Tabs.Screen
            name="index"
            options={{
              title: 'Lector',
              tabBarIcon: ({ color, focused }) => (
                <Text style={{ color, fontSize: focused ? 18 : 16 }}>
                  {focused ? '▶' : '▷'}
                </Text>
              ),
            }}
          />
          <Tabs.Screen
            name="explore"
            options={{
              title: 'Libros',
              tabBarIcon: ({ color, focused }) => (
                <Text style={{ color, fontSize: focused ? 17 : 16 }}>
                  {focused ? '◈' : '◇'}
                </Text>
              ),
            }}
          />
        </Tabs>
      </ReaderProvider>
    </ThemeProvider>
  );
}
