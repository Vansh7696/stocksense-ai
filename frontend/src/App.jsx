import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { WatchlistProvider } from './context/WatchlistContext';
import DashboardLayout from './layouts/DashboardLayout';
import DashboardPage from './pages/DashboardPage';
import StockExplorerPage from './pages/StockExplorerPage';
import StockDetailPage from './pages/StockDetailPage';
import WatchlistPage from './pages/WatchlistPage';
import AlertsPage from './pages/AlertsPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import SettingsPage from './pages/SettingsPage';
import RecommendationsPage from './pages/RecommendationsPage';
import BacktestingPage from './pages/BacktestingPage';
import NewsPage from './pages/NewsPage';
import AssistantPage from './pages/AssistantPage';
import PortfolioPage from './pages/PortfolioPage';
import PaperTradingPage from './pages/PaperTradingPage';
import NotFoundPage from './pages/NotFoundPage';
import ProtectedRoute from './components/auth/ProtectedRoute';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <WatchlistProvider>
          <Routes>
            <Route path="/" element={<DashboardLayout />}>
              <Route index element={<DashboardPage />} />
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="login" element={<LoginPage />} />
              <Route path="register" element={<RegisterPage />} />
              <Route path="market-overview" element={<DashboardPage />} />
              <Route path="stocks" element={<StockExplorerPage />} />
              <Route path="stocks/:id" element={<StockDetailPage />} />
              <Route path="watchlist" element={<WatchlistPage />} />
              <Route
                path="alerts"
                element={
                  <ProtectedRoute>
                    <AlertsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="recommendations"
                element={
                  <ProtectedRoute>
                    <RecommendationsPage />
                  </ProtectedRoute>
                }
              />
              <Route path="screener" element={<StockExplorerPage defaultView="screener" />} />
              <Route
                path="portfolio"
                element={
                  <ProtectedRoute>
                    <PortfolioPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="paper-trading"
                element={
                  <ProtectedRoute>
                    <PaperTradingPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="backtesting"
                element={
                  <ProtectedRoute>
                    <BacktestingPage />
                  </ProtectedRoute>
                }
              />
              <Route path="news" element={<NewsPage />} />
              <Route
                path="assistant"
                element={
                  <ProtectedRoute>
                    <AssistantPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="settings"
                element={
                  <ProtectedRoute>
                    <SettingsPage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </WatchlistProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
