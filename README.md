# 💰 FinLedger – Smart Loan Management

**Simplifying Loan Tracking. Making Financial Management Easier.**

FinLedger is a user-friendly loan management application designed to help finance professionals and individual lenders manage customers, maintain loan records, track monthly repayments, calculate interest, and monitor outstanding balances in one place.

## 🚀 Features

- **Customer Management:** Add, update, and manage customer details.
- **Loan Management:** Create and maintain individual loan records.
- **Interest Calculation:** Track monthly interest and principal amounts.
- **Repayment Tracking:** Record payments and monitor pending dues.
- **Mini Financial Statements:** Generate clear loan summaries for customers.
- **Balance Monitoring:** View outstanding loan balances.
- **Excel Support:** Import and export financial records.
- **PDF Statements:** Generate downloadable loan statements.
- **Responsive Design:** Access the application across desktop and mobile devices.

## 🛠️ Tech Stack

- **Frontend:** React.js, Vite, Tailwind CSS
- **Backend:** Node.js, Express.js
- **Database:** SQLite / Supabase (depending on configured deployment)
- **Language:** JavaScript / TypeScript
- **Deployment:** Vercel / Backend Hosting

## 📊 Loan Calculation Model

Example calculation:

| Description | Amount |
|---|---:|
| Initial Loan | ₹1,00,000 |
| Monthly Payment | ₹5,500 |
| Monthly Interest | ₹3,000 |
| Principal Reduction | ₹2,500 |
| Loan Tenure | 36 Months |

FinLedger tracks monthly payments and updates the outstanding principal based on the recorded repayments.

## ⚙️ Installation and Setup

### 1. Clone the repository

```bash
git clone https://github.com/YOUR_USERNAME/FinLedger.git
```

### 2. Navigate to the project folder

```bash
cd FinLedger
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file and add the required configuration:

```env
ADMIN_PASSCODE=your_secure_passcode
```

Add other database or service credentials required by your project configuration.

**Important:** Never commit `.env` files or expose API keys and database credentials.

### 5. Start the application

```bash
npm run dev
```

Open the local URL displayed in your terminal.

## 🎯 Project Objective

The main objective of FinLedger is to simplify loan management by reducing manual calculations, organizing customer information, tracking repayments, and providing accessible financial statements.

## 🔮 Future Enhancements

- Automated payment reminders.
- Advanced financial analytics and dashboards.
- Improved customer payment history.
- Enhanced security and authentication.
- Additional reporting features.

## 👨‍💻 Developer

**Developed by:** Bagu Prasanna

**GitHub:** [@prasanna2012](https://github.com/prasanna2012)
**Live working link :** https://finledger1.onrender.com 
## 📄 License

This project is available for learning and development purposes. Add a suitable open-source license if you intend to distribute it publicly.
