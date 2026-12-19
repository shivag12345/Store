pipeline {
    agent any

    options {
        disableConcurrentBuilds()
    }

    environment {
        IMAGE_TAG = "${BUILD_NUMBER}"
    }

    stages {
        stage('Build and deploy') {
            steps {
                sh 'docker compose up --detach --build'
            }
        }
    }
}
