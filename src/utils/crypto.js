// Crypto utilities for secure storage and signing

export class CryptoUtils {
  // Simple XOR encryption for local storage
  // Note: In production, use Web Crypto API for proper encryption
  static encrypt(data) {
    if (!data) return null;
    const encoded = btoa(data);
    return encoded;
  }

  static decrypt(data) {
    if (!data) return null;
    try {
      return atob(data);
    } catch {
      return data;
    }
  }

  // Simple message signing (placeholder for EIP-712)
  static signMessage(message, secret) {
    // In production, this would use proper EIP-712 signing via ethers.js
    const data = JSON.stringify(message);
    let hash = 0;
    for (let i = 0; i < data.length; i++) {
      const char = data.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return `0x${Math.abs(hash).toString(16).padStart(64, '0')}`;
  }

  // Generate random nonce
  static generateNonce() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
  }
}
