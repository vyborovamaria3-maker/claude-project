/**
 * API client for backend communication
 */

import { getTelegramInitData } from './telegram';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

interface CreatePaymentResponse {
  payUrl: string;
  paymentId: string;
  memo: string;
  amount: number;
}

interface SubscriptionStatusResponse {
  active: boolean;
  subscriptionEnd: string | null;
  userExists: boolean;
  telegramId?: string;
  username?: string | null;
}

class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private async request<T>(
    endpoint: string,
    options?: RequestInit
  ): Promise<ApiResponse<T>> {
    try {
      const headers = new Headers(options?.headers);
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        ...options,
        headers,
      });

      const data = await response.json();
      
      if (!response.ok) {
        return {
          success: false,
          error: data.error || `HTTP ${response.status}`,
        };
      }

      return { success: true, data };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Network error',
      };
    }
  }

  /**
   * Create payment and get Solana Pay URL
   */
  async createPayment(params: {
    plan?: 'premium';
  } = {}): Promise<ApiResponse<CreatePaymentResponse>> {
    const initData = getTelegramInitData();
    if (!initData) {
      return { success: false, error: 'Open the Mini App inside Telegram to authenticate.' };
    }
    return this.request('/api/subscription/create', {
      method: 'POST',
      body: JSON.stringify({
        initData,
        plan: params.plan || 'premium',
      }),
    });
  }

  /**
   * Check subscription status
   */
  async getSubscriptionStatus(): Promise<ApiResponse<SubscriptionStatusResponse>> {
    const initData = getTelegramInitData();
    if (!initData) {
      return { success: false, error: 'Open the Mini App inside Telegram to authenticate.' };
    }
    return this.request('/api/subscription/status', {
      headers: { 'x-telegram-init-data': initData },
    });
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<ApiResponse<{ status: string; timestamp: string }>> {
    return this.request('/health');
  }
}

export const api = new ApiClient(API_BASE_URL);
export type { CreatePaymentResponse, SubscriptionStatusResponse };
