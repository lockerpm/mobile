import { useCallback, useState } from "react"
import { ImageStyle, Platform, StyleProp, View, ViewStyle } from "react-native"
import { useNavigation } from "@react-navigation/native"

import { UnAuthScreenProps } from "app/navigators"
import { useSocialLogin } from "app/services/hook"

import { GithubLogin } from "./GithubLogin"
import { MicrosoftLogin } from "./MicrosoftLogin"
import { SocialConsentModal } from "./SocialConsentModal"
import { ImageIcon } from "../../cores"

const IS_IOS = Platform.OS === "ios"

interface Props {
  isSingIn: boolean
  setIsLoading: (val: boolean) => void
  onLoggedIn: (newUser: boolean, token: string) => Promise<void>
  style?: StyleProp<ViewStyle>
}

export const SocialLogin = ({ style, isSingIn, setIsLoading, onLoggedIn }: Props) => {
  const navigation = useNavigation<UnAuthScreenProps<"loginStack">["navigation"]>()
  const [isConsentOpen, setIsConsentOpen] = useState(false)

  // Account has not agreed to the Terms of Service yet:
  // - Sign in: push the full-screen "Create account" screen
  // - Sign up: show the "Before you continue" popup
  const onRequireConsent = useCallback(() => {
    if (isSingIn) {
      navigation.navigate("unAuthStack", {
        screen: "loginStack",
        params: {
          screen: "socialSignupConsent",
        },
      })
    } else {
      setIsConsentOpen(true)
    }
  }, [isSingIn, navigation])

  const callbackProps = { setIsLoading, onLoggedIn, onRequireConsent }
  const { googleLogin, facebookLogin, appleLogin } = useSocialLogin(callbackProps)

  return (
    <View style={[style, $centerRowSpaceBtw]}>
      {!isSingIn && (
        <SocialConsentModal
          isOpen={isConsentOpen}
          onClose={() => setIsConsentOpen(false)}
          onLoggedIn={onLoggedIn}
        />
      )}
      <ImageIcon style={$mh16} icon={"google"} size={32} onPress={googleLogin} />
      {IS_IOS && <ImageIcon style={$mh16} icon={"apple"} size={32} onPress={appleLogin} />}
      <ImageIcon style={$mh16} icon={"facebook"} size={32} onPress={facebookLogin} />

      <GithubLogin {...callbackProps} />
      <MicrosoftLogin {...callbackProps} />
      {isSingIn && (
        <ImageIcon
          style={$mh16}
          icon={"sso"}
          size={32}
          onPress={() => {
            navigation.navigate("unAuthStack", {
              screen: "ssoStack",
              params: {
                screen: "ssoIdentifier",
              },
            })
          }}
        />
      )}
    </View>
  )
}

const $centerRowSpaceBtw: ViewStyle = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "center",
}

const $mh16: ImageStyle = {
  marginHorizontal: 12,
}
