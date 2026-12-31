// Algorithm of a user's public/private key pair, used to wrap keys for another user.
export enum AsymmetricKeyType {
  Rsa2048 = 0,
  MlKem768P384 = 1, // composite ML-KEM-768 + ECDH P-384
}
