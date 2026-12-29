import { useState } from "react"
import { Modal, Pressable, StyleSheet, View, ViewStyle } from "react-native"

import { Button, Text } from "@/components/cores"
import { useSocialLoginConsent } from "@/services/hook"
import { ThemedStyle } from "@/theme"
import { useAppTheme } from "@/utils/useAppTheme"

import { TermsConsentForm } from "./TermsConsentForm"

type Props = {
  isOpen: boolean
  /** Hide the popup (visibility state only; token/provider cleanup is done here) */
  onClose: () => void
  onLoggedIn: (newUser: boolean, token: string) => void
}

/**
 * "Before you continue" popup shown on the Sign up screen when a social account
 * has not agreed to the Terms of Service yet (`is_activated === false`).
 */
export const SocialConsentModal = ({ isOpen, onClose, onLoggedIn }: Props) => {
  const { themed } = useAppTheme()
  const { accept, cancel, isSubmitting } = useSocialLoginConsent(onLoggedIn)

  // Cancel button, tap outside and Android hardware back all end up here
  const onCancel = () => {
    if (isSubmitting) return
    onClose()
    cancel()
  }

  const onContinue = async (agreeTerms: boolean, keepMeUpdated: boolean) => {
    const result = await accept({ agreeTerms, keepMeUpdated })
    // "retry": /sso/me/term failed, toast already shown => keep the popup open
    if (result !== "retry") {
      onClose()
    }
  }

  return (
    <Modal
      transparent
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      visible={isOpen}
      onRequestClose={onCancel}
    >
      <View style={styles.container}>
        <Pressable
          style={[StyleSheet.absoluteFill, themed($backdrop)]}
          onPress={onCancel}
          accessible={false}
        />
        {/* Mounted only while open, so the checkboxes reset every time the popup opens */}
        {isOpen && (
          <View style={themed($card)}>
            <ConsentContent
              isSubmitting={isSubmitting}
              onCancel={onCancel}
              onContinue={onContinue}
            />
          </View>
        )}
      </View>
    </Modal>
  )
}

const ConsentContent = ({
  isSubmitting,
  onCancel,
  onContinue,
}: {
  isSubmitting: boolean
  onCancel: () => void
  onContinue: (agreeTerms: boolean, keepMeUpdated: boolean) => void
}) => {
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [keepMeUpdated, setKeepMeUpdated] = useState(false)

  return (
    <>
      <Text weight="semiBold" size="lg" tx="social_consent:popup_title" />
      <Text preset="label" size="xs" tx="social_consent:popup_desc" style={styles.desc} />

      <TermsConsentForm
        agreeTerms={agreeTerms}
        keepMeUpdated={keepMeUpdated}
        onChangeAgreeTerms={setAgreeTerms}
        onChangeKeepMeUpdated={setKeepMeUpdated}
        disabled={isSubmitting}
      />

      <View style={styles.actions}>
        <Button
          preset="secondary"
          tx="social_consent:cancel"
          disabled={isSubmitting}
          onPress={onCancel}
          style={styles.action}
        />
        <Button
          tx="social_consent:continue_btn"
          loading={isSubmitting}
          disabled={!agreeTerms || isSubmitting}
          onPress={() => onContinue(agreeTerms, keepMeUpdated)}
          style={[styles.action, styles.ml12]}
        />
      </View>
    </>
  )
}

const $backdrop: ThemedStyle<ViewStyle> = ({ colors }) => ({
  backgroundColor: colors.transparentModal,
})

const $card: ThemedStyle<ViewStyle> = ({ colors }) => ({
  alignSelf: "center",
  backgroundColor: colors.background,
  borderRadius: 12,
  maxWidth: 480,
  padding: 20,
  width: "100%",
})

const styles = StyleSheet.create({
  action: {
    flex: 1,
  },
  actions: {
    flexDirection: "row",
    marginTop: 16,
  },
  container: {
    flex: 1,
    justifyContent: "center",
    padding: 16,
  },
  desc: {
    marginBottom: 8,
    marginTop: 4,
  },
  ml12: {
    marginLeft: 12,
  },
})
