from fastapi import FastAPI  
from pydantic import BaseModel ,Field
import pandas as pd 
import joblib 
from contextlib import asynccontextmanager
from typing import Annotated  
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles 

 
ml_model={}
@asynccontextmanager 
async def lifespan(app:FastAPI):
    ml_model['model'] = joblib.load('credit_risk_model.pkl')
    ml_model['threshold']= joblib.load('best_threshould.pkl')
    
    yield  
    
    ml_model.clear()
        
app = FastAPI(lifespan=lifespan)   


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"]
)

class LoanApplication(BaseModel):

    person_age: Annotated[int, Field(ge=18)]
    person_income: Annotated[float, Field(gt=0)]
    person_home_ownership: str
    person_emp_length: Annotated[int, Field(ge=0)]
    loan_intent: str
    loan_grade: str
    loan_amnt: Annotated[float, Field(gt=0)]
    loan_int_rate: Annotated[float, Field(ge=0)]
    loan_percent_income: Annotated[float, Field(ge=0)]
    cb_person_default_on_file: bool
    cb_person_cred_hist_length: Annotated[int, Field(ge=0)]

    

@app.post("/predict")
def predict(data : LoanApplication):
      input_df = pd.DataFrame([data.dict()]) 
      probability = ml_model['model'].predict_proba(input_df)[:, 1][0]
      prediction = int(probability>=ml_model['threshold'])       
      return {
          "default_probability":probability,
          "default_prediction":prediction ,
          "threshold":ml_model["threshold"] ,
          "Result":"Highg Risk" if prediction==1 else "Low Risk "
       }
      
app.mount(
    "/",
    StaticFiles(directory="static", html=True),
    name="static"
)