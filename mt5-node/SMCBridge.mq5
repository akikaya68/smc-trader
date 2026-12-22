//+------------------------------------------------------------------+
//| SMCBridge.mq5 — export JSON des bougies pour SMC TRADER PRO      |
//|                                                                   |
//| À installer dans le terminal MT5 WellTrade :                      |
//|   1. Copier ce fichier dans <Données MT5>\MQL5\Experts\           |
//|   2. L'ouvrir dans MetaEditor et le compiler (F7)                 |
//|   3. Le glisser sur un graphique, régler la liste des symboles    |
//|   4. Les fichiers smc_*.json apparaissent dans le dossier commun  |
//|      %APPDATA%\MetaQuotes\Terminal\Common\Files                   |
//|                                                                   |
//| LECTURE SEULE : l'EA n'envoie aucun ordre, il n'écrit que des     |
//| fichiers JSON de bougies.                                         |
//+------------------------------------------------------------------+
#property copyright "SMC TRADER PRO"
#property version   "1.00"
#property strict

input string InpSymbols = "FX Vol 20,FX Vol 40,FX Vol 60,FX Vol 80,FX Vol 99,SFX Vol 20,SFX Vol 40,SFX Vol 60,SFX Vol 80,SFX Vol 99,PainX 400,PainX 600,PainX 800,PainX 999,PainX 1200,GainX 400,GainX 600,GainX 800,GainX 999,GainX 1200,FlipX 1,FlipX 2,FlipX 3,FlipX 4,FlipX 5,SwitchX 600,SwitchX 1200,SwitchX 1800,BreakX 600,BreakX 1200,BreakX 1800,TrendX 600,TrendX 1200,TrendX 1800,PlusX 1,FiboX,QuadX,MAX PainX 1000,MAX PainX 2000,MAX GainX 1000,MAX GainX 2000";
input string InpTFs     = "M5,M15,H1,H4";  // Périodes exportées (séparées par virgule)
input int    InpCount            = 300;        // Nombre de bougies par symbole et période
input int    InpSeconds          = 10;         // Fréquence d'export (secondes)

string Sanitize(const string sym)
  {
   string out = "";
   for(int i = 0; i < StringLen(sym); i++)
     {
      ushort c = StringGetCharacter(sym, i);
      if((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))
         out += ShortToString(c);
      else
         out += "_";
     }
   return out;
  }

string TfToStr(ENUM_TIMEFRAMES tf)
  {
   switch(tf)
     {
      case PERIOD_M1:  return "M1";
      case PERIOD_M5:  return "M5";
      case PERIOD_M15: return "M15";
      case PERIOD_M30: return "M30";
      case PERIOD_H1:  return "H1";
      case PERIOD_H4:  return "H4";
      case PERIOD_D1:  return "D1";
      case PERIOD_W1:  return "W1";
      case PERIOD_MN1: return "MN1";
     }
   return EnumToString(tf);
  }

ENUM_TIMEFRAMES TfFromStr(const string s)
  {
   string v = s;
   StringTrimLeft(v);
   StringTrimRight(v);
   if(v == "M1")   return PERIOD_M1;
   if(v == "M5")   return PERIOD_M5;
   if(v == "M15")  return PERIOD_M15;
   if(v == "M30")  return PERIOD_M30;
   if(v == "H1")   return PERIOD_H1;
   if(v == "H4")   return PERIOD_H4;
   if(v == "D1")   return PERIOD_D1;
   if(v == "W1")   return PERIOD_W1;
   if(v == "MN1")  return PERIOD_MN1;
   return PERIOD_CURRENT;
  }

int ParseTfs(ENUM_TIMEFRAMES &out[])
  {
   string parts[];
   int k = StringSplit(InpTFs, ',', parts);
   int n = 0;
   ArrayResize(out, k);
   for(int i = 0; i < k; i++)
     {
      ENUM_TIMEFRAMES tf = TfFromStr(parts[i]);
      if(tf != PERIOD_CURRENT)
        {
         out[n] = tf;
         n++;
        }
     }
   ArrayResize(out, n);
   return n;
  }

void ExportSymbol(const string sym, const ENUM_TIMEFRAMES tf)
  {
   if(!SymbolSelect(sym, true))
     {
      Print("SMCBridge : symbole introuvable dans le Market Watch : ", sym);
      return;
     }
   MqlRates rates[];
   int n = CopyRates(sym, tf, 0, InpCount, rates);
   if(n <= 0)
     {
      Print("SMCBridge : pas de données pour ", sym, " ", TfToStr(tf), " (erreur ", GetLastError(), ")");
      return;
     }
   string json = "{\"symbol\":\"" + sym + "\",\"timeframe\":\"" + TfToStr(tf) +
                 "\",\"updated\":" + IntegerToString((long)TimeCurrent()) + ",\"data\":[";
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   for(int i = 0; i < n; i++)
     {
      if(i > 0) json += ",";
      json += "{\"time\":" + IntegerToString((long)rates[i].time) +
              ",\"open\":"  + DoubleToString(rates[i].open,  digits) +
              ",\"high\":"  + DoubleToString(rates[i].high,  digits) +
              ",\"low\":"   + DoubleToString(rates[i].low,   digits) +
              ",\"close\":" + DoubleToString(rates[i].close, digits) +
              ",\"tick_volume\":" + IntegerToString((long)rates[i].tick_volume) + "}";
     }
   json += "]}";
   string fname = "smc_" + Sanitize(sym) + "_" + TfToStr(tf) + ".json";
   int h = FileOpen(fname, FILE_COMMON | FILE_WRITE | FILE_TXT | FILE_ANSI);
   if(h == INVALID_HANDLE)
     {
      Print("SMCBridge : impossible d'écrire ", fname, " (erreur ", GetLastError(), ")");
      return;
     }
   FileWriteString(h, json);
   FileClose(h);
  }

int OnInit()
  {
   ENUM_TIMEFRAMES tfs[];
   int ntf = ParseTfs(tfs);
   string labels = "";
   for(int i = 0; i < ntf; i++) labels += (i > 0 ? "," : "") + TfToStr(tfs[i]);
   EventSetTimer(MathMax(2, InpSeconds));
   Print("SMCBridge démarré : ", InpSymbols, " | TF=", labels,
         " | ", InpCount, " bougies | export toutes les ", InpSeconds, " s");
   OnTimer();
   return(INIT_SUCCEEDED);
  }

void OnTimer()
  {
   ENUM_TIMEFRAMES tfs[];
   int ntf = ParseTfs(tfs);
   if(ntf == 0)
     {
      Print("SMCBridge : InpTFs ne contient aucune période valide (", InpTFs, ")");
      return;
     }
   string syms[];
   int k = StringSplit(InpSymbols, ',', syms);
   for(int i = 0; i < k; i++)
     {
      string sym = syms[i];
      StringTrimLeft(sym);
      StringTrimRight(sym);
      if(StringLen(sym) > 0)
         for(int t = 0; t < ntf; t++)
            ExportSymbol(sym, tfs[t]);
     }
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
  }
//+------------------------------------------------------------------+
