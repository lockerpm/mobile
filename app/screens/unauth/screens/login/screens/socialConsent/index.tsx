import { FC, useEffect, useRef, useState } from "react"
import { BackHandler, StyleSheet, View } from "react-native"

import { Button, Logo, Screen, Text } from "app/components/cores"
import { TermsConsentForm } from "app/components/utils"
import { LoginScreenProps } from "app/navigators"
import { hasPendingSocialConsent, useSocialLoginConsent } from "app/services/hook"

import { useLoggedIn } from "../../../hook/useLoggedIn"

/**
 * Full-screen "Create account" consent, pushed from the Sign in screen when a
 * social account has not agreed to the Terms of Service yet.
 *
 * The pending SSO token lives in memory (`pendingSocialSession`), never in
 * route params. Leaving this screen without agreeing (Cancel, back gesture,
 * hardware back) drops the token and signs out of the social provider.
 */
export const SocialSignupConsentScreen: FC<LoginScreenProps<"socialSignupConsent">> = ({
  navigation,
}) => {
  const { onLoggedIn } = useLoggedIn()
  const { accept, cancel, isSubmitting } = useSocialLoginConsent(onLoggedIn)

  const [agreeTerms, setAgreeTerms] = useState(false)
  const [keepMeUpdated, setKeepMeUpdated] = useState(false)

  const leftRef = useRef(false)
  const goBack = () => {
    if (leftRef.current) return
    leftRef.current = true
    navigation.goBack()
  }

  const onCreateAccount = async () => {
    const result = await accept({ agreeTerms, keepMeUpdated })
    // "done": useLoggedIn resets navigation. "retry": stay so the user can try again.
    if (result === "aborted") {
      goBack()
    }
  }

  // ---------------- EFFECT --------------------

  // Nothing to consent to (e.g. app reloaded and the in-memory token is gone)
  useEffect(() => {
    if (!hasPendingSocialConsent()) {
      goBack()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Any way of leaving without agreeing => cancel the pending social login.
  // After a successful accept the session is already cleared, so this is a no-op.
  useEffect(() => {
    return navigation.addListener("beforeRemove", () => {
      if (hasPendingSocialConsent()) {
        cancel()
      }
    })
  }, [navigation, cancel])

  // Block leaving while /sso/me/term is in flight
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !isSubmitting })
    const listener = BackHandler.addEventListener("hardwareBackPress", () => isSubmitting)
    return () => listener.remove()
  }, [navigation, isSubmitting])

  // ---------------- RENDER ---------------------

  return (
    <Screen
      preset="auto"
      safeAreaEdges={["top", "bottom"]}
      contentContainerStyle={styles.container}
    >
      <Logo preset="cystack-logo" style={styles.logo} />
      <Text weight="semiBold" size="xl" tx="social_consent:screen_title" style={styles.title} />
      <Text preset="label" size="sm" tx="social_consent:screen_desc" style={styles.centerText} />

      <TermsConsentForm
        agreeTerms={agreeTerms}
        keepMeUpdated={keepMeUpdated}
        onChangeAgreeTerms={setAgreeTerms}
        onChangeKeepMeUpdated={setKeepMeUpdated}
        disabled={isSubmitting}
        style={styles.form}
      />

      <View style={styles.actions}>
        <Button
          tx="social_consent:create_account"
          loading={isSubmitting}
          disabled={!agreeTerms || isSubmitting}
          onPress={onCreateAccount}
        />
        <Button
          preset="secondary"
          tx="social_consent:cancel"
          disabled={isSubmitting}
          onPress={goBack}
          style={styles.cancel}
        />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  actions: {
    marginTop: 24,
  },
  cancel: {
    marginTop: 12,
  },
  centerText: {
    textAlign: "center",
  },
  container: {
    paddingHorizontal: 16,
    paddingTop: 32,
  },
  form: {
    marginTop: 24,
  },
  logo: {
    alignSelf: "center",
    height: 70,
    marginBottom: 24,
    width: 70,
  },
  title: {
    marginBottom: 8,
    textAlign: "center",
  },
})
