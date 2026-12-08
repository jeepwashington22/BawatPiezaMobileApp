import { fonts, useTheme, type ThemeColors } from '../../../theme';
import { Image, StyleSheet, View } from 'react-native';
import { AppText as Text } from '../../../components/app-text';
import { ScreenShell } from '../../../components/screen-shell';

export default function AboutScreen() {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  return (
    <ScreenShell title="About" showBack>
      <View style={styles.hero}>
        <Image source={require('../../../../assets/images/LOGO3.png')} style={styles.logo} resizeMode="contain" />
        <Text style={styles.tagline}>Kinetic to Electricity</Text>
        <Text style={styles.version}>Mobile App v1.0.0</Text>
        <Text style={styles.aboutTitle}>About BawatPieza</Text>
        <View style={styles.titleAccent} />
      </View>

      <Text style={styles.description}>
        BawatPieza combines piezoelectric tiles with a dynamo to turn footsteps
        into electricity. Each step compresses the tile and creates an electrical
        pulse in the piezoelectric material. As the tile springs back, its motion
        drives the dynamo to generate another pulse. The electronics condition and
        combine the output, then store the energy in a battery for lighting and
        other low-power devices.
      </Text>

      <Text style={styles.copyright}>© 2026 BawatPieza Team · All rights reserved</Text>
    </ScreenShell>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  hero: { alignItems: 'center', marginBottom: 10 },
  logo: {
    width: 250,
    height: 140,
    marginBottom: 4,
  },
  tagline: {
    color: c.orange,
    fontSize: 12,
    fontFamily: fonts.bold,
    letterSpacing: 1.2,
    marginTop: 2,
    textTransform: 'uppercase',
  },
  version: { color: c.muted, fontSize: 11, fontFamily: fonts.medium, marginTop: 7 },
  aboutTitle: {
    color: c.text,
    fontSize: 25,
    fontFamily: fonts.extrabold,
    letterSpacing: -0.5,
    marginTop: 20,
  },
  titleAccent: {
    width: 42,
    height: 3,
    borderRadius: 2,
    backgroundColor: c.orange,
    marginTop: 10,
  },
  description: {
    color: c.muted,
    fontSize: 14,
    fontFamily: fonts.regular,
    lineHeight: 24,
    textAlign: 'justify',
    marginHorizontal: 3,
    marginTop: 12,
    marginBottom: 20,
  },
  copyright: {
    color: c.muted,
    fontSize: 10,
    fontFamily: fonts.medium,
    textAlign: 'center',
    marginTop: 14,
  },
});



