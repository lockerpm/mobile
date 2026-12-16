import { StyleProp, StyleSheet, TouchableOpacity, View, ViewStyle } from "react-native"

import { Checkbox, PressableText, Text } from "@/components/cores"
import { useAppLocale } from "@/i18n"
import { openPrivacyPolicy, openTerms } from "@/utils/openLinkInBrowser"
import { useAppTheme } from "@/utils/useAppTheme"

type Props = {
  agreeTerms: boolean
  keepMeUpdated: boolean
  onChangeAgreeTerms: (val: boolean) => void
  onChangeKeepMeUpdated: (val: boolean) => void
  disabled?: boolean
  style?: StyleProp<ViewStyle>
}

/**
 * Terms of Service + marketing checkboxes.
 * Shared by the signup consent popup and the login "Create account" screen.
 */
export const TermsConsentForm = (props: Props) => {
  const { agreeTerms, keepMeUpdated, onChangeAgreeTerms, onChangeKeepMeUpdated, disabled, style } =
    props
  const {
    theme: { colors },
  } = useAppTheme()
  const { translate } = useAppLocale()

  return (
    <View style={style}>
      <TouchableOpacity
        style={styles.row}
        disabled={disabled}
        onPress={() => onChangeAgreeTerms(!agreeTerms)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: agreeTerms, disabled }}
      >
        <Checkbox value={agreeTerms} disabled={disabled} onValueChange={onChangeAgreeTerms} />
        {/* Links are their own touchables, so tapping them opens the browser instead of toggling */}
        <View style={styles.label}>
          <Text size="sm" text={translate("social_consent:agree_prefix") + " "} />
          <PressableText
            size="sm"
            color={colors.primary}
            onPress={openTerms}
            accessibilityRole="link"
            tx="social_consent:terms"
          />
          <Text size="sm" text={" " + translate("common:and") + " "} />
          <PressableText
            size="sm"
            color={colors.primary}
            onPress={openPrivacyPolicy}
            accessibilityRole="link"
            tx="social_consent:privacy"
          />
        </View>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.row}
        disabled={disabled}
        onPress={() => onChangeKeepMeUpdated(!keepMeUpdated)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: keepMeUpdated, disabled }}
      >
        <Checkbox value={keepMeUpdated} disabled={disabled} onValueChange={onChangeKeepMeUpdated} />
        <View style={styles.label}>
          <Text size="sm" tx="social_consent:keep_me_updated" />
        </View>
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  label: {
    alignItems: "center",
    flexDirection: "row",
    flexGrow: 1,
    flexShrink: 1,
    flexWrap: "wrap",
    marginLeft: 12,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    marginVertical: 8,
  },
})
