# CSC418 Assignment 4 – Expense Tracker on Kubernetes (Minikube)

Farheen Anwar (SP23-BAI-013)

An Expense Tracker web app (Node.js + Express) with a MySQL 8 database server on a
single-node Minikube cluster.

| File | Objects | Purpose |
|---|---|---|
| `k8s/namespace-and-config.yaml` | Namespace, ConfigMap, Secret | `expense-a4` namespace, settings, MySQL passwords |
| `k8s/mysql-storage.yaml` | PersistentVolume, PersistentVolumeClaim | 2 GiB persistent storage for MySQL |
| `k8s/mysql.yaml` | Deployment + Service | Database server, 1 replica, ClusterIP `mysql:3306` |
| `k8s/web.yaml` | Deployment + Service | Web server, 2 replicas, NodePort `30090` |
| `k8s/hpa.yaml` | HorizontalPodAutoscaler | Web server 1–7 replicas, target 70% memory |
| `k8s/stress-test.yaml` | Pod | Memory stress generator for the HPA test only |

Image: `nigehbaan12/expense-tracker:1.0`, built from `app/`.

## Steps on the EC2 instance

```bash
alias k='sudo -u jenkins -H kubectl'
```

### 1. Copy the project to the server and build the image
From Windows (PowerShell), in the folder with the zip:
```
scp -i "C:\Users\PMYLS\Downloads\csc418-jenkins-key.pem" expense-tracker-a4.zip ec2-user@<EC2-IP>:/tmp/
```
On the server:
```bash
cd /tmp && unzip -o expense-tracker-a4.zip && cd expense-tracker-a4
sudo docker build -t nigehbaan12/expense-tracker:1.0 app
sudo docker login -u nigehbaan12
sudo docker push nigehbaan12/expense-tracker:1.0
sudo docker logout
```

### 2. Storage and MySQL
```bash
k apply -f k8s/namespace-and-config.yaml
k apply -f k8s/mysql-storage.yaml
k get pv expense-mysql-pv
k get pvc -n expense-a4
k apply -f k8s/mysql.yaml
k get pods -n expense-a4 -w        # wait for mysql 1/1 Running (about 1 minute), Ctrl+C
k get pods,svc -n expense-a4
```

### 3. Web server
```bash
k apply -f k8s/web.yaml
k rollout status deployment/expense-web -n expense-a4
k get deploy,pods,svc -n expense-a4 -o wide
sudo -u jenkins -H bash -c 'nohup kubectl -n expense-a4 port-forward --address 0.0.0.0 service/expense-web 8081:8080 > /tmp/pf-expense.log 2>&1 &'
```
Open `http://<EC2-IP>:8081` and add a few expenses.

Load balancing across the replicas:
```bash
for i in $(seq 8); do curl -s http://$(sudo -u jenkins -H minikube ip):30090/ | grep -o 'pod-name">[^<]*'; done
```

### 4. Persistence test
```bash
k exec -n expense-a4 deploy/mysql -- sh -c 'mysql -u expense -pexpense123 expensedb -e "SELECT id, description, amount, category FROM expenses;"'
k delete pod -n expense-a4 -l tier=database
k get pods -n expense-a4 -w        # wait for the new mysql pod 1/1 Running, Ctrl+C
k exec -n expense-a4 deploy/mysql -- sh -c 'mysql -u expense -pexpense123 expensedb -e "SELECT id, description, amount, category FROM expenses;"'
```

### 5. HPA on memory
```bash
k apply -f k8s/hpa.yaml
sleep 30; k get hpa -n expense-a4; k top pods -n expense-a4
```
Idle memory is about 25% of the request, so the HPA scales 2 → 1 within about a minute.

Second SSH window: `k get hpa -n expense-a4 -w`

First window:
```bash
k apply -f k8s/stress-test.yaml
k top pods -n expense-a4           # repeat every ~30 s
k get pods -n expense-a4
k describe hpa expense-web-hpa -n expense-a4
```
Replicas rise to 7. Then stop the stress:
```bash
k delete pod memory-stress -n expense-a4
k describe hpa expense-web-hpa -n expense-a4 | tail -12
```
Within about 3 minutes the HPA scales back to 1.

### 6. Clean up
```bash
pkill -f "port-forward.*expense-a4" || true
k delete -f k8s/ --ignore-not-found
```
