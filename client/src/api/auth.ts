import api, { setAuthToken } from './api'

// Description: Register a new user
// Endpoint: POST /api/auth/register
export const registerUser = async (data: { username: string; password: string }) => {
  const response = await api.post('/auth/register', data)
  if (response.data?.token) {
    setAuthToken(response.data.token)
    localStorage.setItem('docqai_user', JSON.stringify(response.data.user))
  }
  return response.data
}

// Description: Login
// Endpoint: POST /api/auth/login
export const loginUser = async (data: { username: string; password: string }) => {
  const response = await api.post('/auth/login', data)
  if (response.data?.token) {
    setAuthToken(response.data.token)
    localStorage.setItem('docqai_user', JSON.stringify(response.data.user))
  }
  return response.data
}

export const logoutUser = () => {
  setAuthToken(null)
  localStorage.removeItem('docqai_user')
}
