import { requestError } from './requestError';
import axios from 'axios';
import { Service } from '../services';
import { setAuthToken, getAuthToken, API_BASE_URL } from '../config/api';

export interface LoginCredentials {
  username: string;
  password: string;
}

export const login = async (credentials: LoginCredentials, remember = true) => {
  try {
    // 使用URLSearchParams来发送application/x-www-form-urlencoded格式的数据
    const params = new URLSearchParams();
    params.append('username', credentials.username);
    params.append('password', credentials.password);
    params.append('grant_type', 'password');
    params.append('scope', remember ? 'remember' : '');
    
    const response = await axios.post(
      `${API_BASE_URL}/api/v1/auth/login`,
      params.toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        withCredentials: true,
      }
    );
    
    if (response.data?.access_token) {
      setAuthToken(response.data.access_token);
      return response.data;
    }
    
    throw new Error('登录失败：未收到访问令牌');
  } catch (cause) {
    const error = requestError(cause);
    if (error.status === 401) throw new Error('用户名或密码错误');
    if (error.status === 422) throw new Error(error.detail || '请求参数验证失败');
    if (error.detail) throw new Error(error.detail);
    // 处理网络错误和 CORS 错误
    if (error?.code === 'ERR_NETWORK' || error?.message === 'Network Error') {
      // 检查是否是 CORS 错误
      const isCorsError = error?.message?.includes('CORS') || 
                         error?.request?.status === 0 ||
                         (error?.request?.readyState === 4 && !error.status);
      
      if (isCorsError) {
        throw new Error('跨域请求被阻止。请配置后端 CORS 或使用 Nginx 反向代理');
      } else {
        throw new Error('网络连接失败，请检查网络连接或服务器是否可用');
      }
    }
    
    if (error?.message) {
      throw new Error(error.message);
    }
    
    throw new Error('登录失败，请检查网络连接和用户名密码');
  }
};

export const logout = async () => {
  try {
    await axios.post(`${API_BASE_URL}/api/v1/auth/logout`, {}, { withCredentials: true });
  } finally {
    setAuthToken(null);
    window.location.href = '/login';
  }
};

export const isAuthenticated = (): boolean => {
  return !!getAuthToken();
};

export const getCurrentUser = async () => Service.readUserMeApiV1UsersMeGet();
